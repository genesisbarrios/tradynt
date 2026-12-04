// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title Tradynt BinaryMarket (Sepolia testnet)
/// @notice YES/NO prediction markets that mirror real Polymarket questions, with test USDC collateral.
///         Pricing is a fixed-product market maker (as in Gnosis FPMM): 1 collateral mints 1 YES + 1 NO,
///         and the pool keeps yesReserve * noReserve constant on each trade.
///         P(YES) = noReserve / (yesReserve + noReserve).
///         TESTNET ONLY. Resolution is by the owner, who copies the Polymarket outcome.
contract BinaryMarket is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Outcome { Unresolved, Yes, No, Invalid }

    struct Market {
        string question;
        string referenceId; // Polymarket market id (reference only)
        uint64 closesAt; // no trading after this time
        uint256 yesReserve;
        uint256 noReserve;
        uint256 feesCollected;
        Outcome outcome;
    }

    IERC20 public immutable collateral;
    uint256 public constant FEE_BPS = 100; // 1%
    uint256 public constant PRICE_SCALE = 1e18;

    Market[] internal _markets;
    mapping(uint256 => mapping(address => uint256)) public yesShares;
    mapping(uint256 => mapping(address => uint256)) public noShares;

    event MarketCreated(uint256 indexed id, string question, string referenceId, uint64 closesAt, uint256 yesPriceE18);
    event Bought(uint256 indexed id, address indexed buyer, bool yes, uint256 collateralIn, uint256 sharesOut, uint256 fee);
    event Resolved(uint256 indexed id, Outcome outcome);
    event Redeemed(uint256 indexed id, address indexed user, uint256 payout);

    error MarketClosed();
    error MarketNotResolved();
    error AlreadyResolved();
    error BadPrice();
    error Slippage(uint256 sharesOut, uint256 minShares);
    error ZeroAmount();
    error UnknownMarket();

    constructor(IERC20 collateral_, address owner_) Ownable(owner_) {
        collateral = collateral_;
    }

    // ── Admin ────────────────────────────────────────────────────────────

    /// @param liquidity collateral the owner seeds into the pool
    /// @param yesPriceE18 initial YES probability (1e18 = 100%), e.g. the Polymarket price
    function createMarket(string calldata question, string calldata referenceId, uint64 closesAt, uint256 liquidity, uint256 yesPriceE18)
        external
        onlyOwner
        returns (uint256 id)
    {
        if (liquidity == 0) revert ZeroAmount();
        if (yesPriceE18 < 1e16 || yesPriceE18 > 99e16) revert BadPrice(); // 1%..99%
        collateral.safeTransferFrom(msg.sender, address(this), liquidity);

        // Price = no / (yes + no). Put `liquidity` on the larger side and scale the other so the price matches;
        // the excess shares of the smaller-reserve outcome go to the owner (standard FPMM funding).
        uint256 yesR;
        uint256 noR;
        if (yesPriceE18 >= PRICE_SCALE / 2) {
            noR = liquidity;
            yesR = (liquidity * (PRICE_SCALE - yesPriceE18)) / yesPriceE18;
        } else {
            yesR = liquidity;
            noR = (liquidity * yesPriceE18) / (PRICE_SCALE - yesPriceE18);
        }
        id = _markets.length;
        _markets.push(Market(question, referenceId, closesAt, yesR, noR, 0, Outcome.Unresolved));
        if (liquidity > yesR) yesShares[id][msg.sender] += liquidity - yesR;
        if (liquidity > noR) noShares[id][msg.sender] += liquidity - noR;
        emit MarketCreated(id, question, referenceId, closesAt, yesPriceE18);
    }

    function resolve(uint256 id, Outcome outcome) external onlyOwner {
        Market storage m = _market(id);
        if (m.outcome != Outcome.Unresolved) revert AlreadyResolved();
        if (outcome == Outcome.Unresolved) revert BadPrice();
        m.outcome = outcome;
        emit Resolved(id, outcome);
    }

    // ── Trading ──────────────────────────────────────────────────────────

    function quoteBuy(uint256 id, bool yes, uint256 collateralIn) public view returns (uint256 sharesOut, uint256 fee) {
        Market storage m = _market(id);
        fee = (collateralIn * FEE_BPS) / 10_000;
        uint256 inv = collateralIn - fee;
        uint256 y = m.yesReserve + inv;
        uint256 n = m.noReserve + inv;
        uint256 k = m.yesReserve * m.noReserve;
        if (yes) {
            uint256 newY = _ceilDiv(k, n);
            sharesOut = y - newY;
        } else {
            uint256 newN = _ceilDiv(k, y);
            sharesOut = n - newN;
        }
    }

    function buy(uint256 id, bool yes, uint256 collateralIn, uint256 minShares) external nonReentrant returns (uint256 sharesOut) {
        Market storage m = _market(id);
        if (m.outcome != Outcome.Unresolved || block.timestamp >= m.closesAt) revert MarketClosed();
        if (collateralIn == 0) revert ZeroAmount();
        uint256 fee;
        (sharesOut, fee) = quoteBuy(id, yes, collateralIn);
        if (sharesOut < minShares) revert Slippage(sharesOut, minShares);

        collateral.safeTransferFrom(msg.sender, address(this), collateralIn);
        uint256 inv = collateralIn - fee;
        m.feesCollected += fee;
        if (yes) {
            m.yesReserve = m.yesReserve + inv - sharesOut;
            m.noReserve += inv;
            yesShares[id][msg.sender] += sharesOut;
        } else {
            m.noReserve = m.noReserve + inv - sharesOut;
            m.yesReserve += inv;
            noShares[id][msg.sender] += sharesOut;
        }
        emit Bought(id, msg.sender, yes, collateralIn, sharesOut, fee);
    }

    /// @notice After resolution: each winning share pays 1 collateral unit. Invalid pays 0.5 per share of either side.
    function redeem(uint256 id) external nonReentrant returns (uint256 payout) {
        Market storage m = _market(id);
        if (m.outcome == Outcome.Unresolved) revert MarketNotResolved();
        uint256 y = yesShares[id][msg.sender];
        uint256 n = noShares[id][msg.sender];
        yesShares[id][msg.sender] = 0;
        noShares[id][msg.sender] = 0;
        if (m.outcome == Outcome.Yes) payout = y;
        else if (m.outcome == Outcome.No) payout = n;
        else payout = (y + n) / 2;
        if (payout > 0) collateral.safeTransfer(msg.sender, payout);
        emit Redeemed(id, msg.sender, payout);
    }

    /// @notice Owner withdraws what is left after resolution (pool reserves + fees beyond what winners can claim).
    function withdrawPool(uint256 id) external onlyOwner nonReentrant returns (uint256 amount) {
        Market storage m = _market(id);
        if (m.outcome == Outcome.Unresolved) revert MarketNotResolved();
        if (m.outcome == Outcome.Yes) amount = m.yesReserve;
        else if (m.outcome == Outcome.No) amount = m.noReserve;
        else amount = (m.yesReserve + m.noReserve) / 2;
        amount += m.feesCollected;
        m.yesReserve = 0;
        m.noReserve = 0;
        m.feesCollected = 0;
        if (amount > 0) collateral.safeTransfer(msg.sender, amount);
    }

    // ── Views ────────────────────────────────────────────────────────────

    function marketCount() external view returns (uint256) {
        return _markets.length;
    }

    function getMarket(uint256 id) external view returns (Market memory) {
        return _market(id);
    }

    function yesPrice(uint256 id) external view returns (uint256) {
        Market storage m = _market(id);
        return (m.noReserve * PRICE_SCALE) / (m.yesReserve + m.noReserve);
    }

    function _market(uint256 id) internal view returns (Market storage) {
        if (id >= _markets.length) revert UnknownMarket();
        return _markets[id];
    }

    function _ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }
}
