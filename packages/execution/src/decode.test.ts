import { createHash } from "node:crypto";
import { Client } from "@hiero-ledger/sdk";
import { describe, expect, it } from "vitest";
import { decodeProposalPayload } from "./decode";
import { buildHbarToTokenSwap, buildTokenAllowance, buildTokenToHbarSwap, SAUCER_TESTNET } from "./hedera/saucerswap";
import { buildMarketBuy, buildUsdcApprove } from "./evm/binaryMarket";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const USER = "0.0.5005";
const EVM = "0x00000000000000000000000000000000000abcde";
const SAUCE = "0.0.1183558";
const b64 = (u: { bytes: Uint8Array }) => Buffer.from(u.bytes).toString("base64");

describe("decodeProposalPayload", () => {
  it("decodes a Hedera BUY (HBAR -> token) from the bytes", () => {
    const client = Client.forTestnet();
    const u = buildHbarToTokenSwap({ client, payerAccountId: USER, recipientEvmAddress: EVM, tokenOut: SAUCE, fee: 3000, amountInTinybar: 5_000_000_000n, amountOutMinimum: 123n, deadlineSec: 1_900_000_000 });
    client.close();
    const txPayload = JSON.stringify([{ description: "buy", transactionId: u.transactionId, bytes: b64(u) }]);
    const d = decodeProposalPayload({ chain: "hedera-testnet", txPayload, payloadHash: sha(txPayload) });
    expect(d.hashOk).toBe(true);
    const s = d.steps[0]!;
    expect(s.kind).toBe("ContractExecute");
    expect(s.to).toBe(SAUCER_TESTNET.router);
    expect(s.payer).toBe(USER);
    expect(s.value).toBe("50 ℏ");
    expect(s.calls.map((c) => c.fn)).toEqual(["exactInput", "refundETH"]);
    const a = s.calls[0]!.args;
    expect(a.recipient!.toLowerCase()).toBe(EVM);
    expect(a).toMatchObject({ path: `${SAUCER_TESTNET.whbarToken} -(0.3%)-> ${SAUCE}`, amountIn: "5000000000", amountOutMinimum: "123" });
  });

  it("decodes a Hedera SELL: exact allowance then swap + unwrap", () => {
    const client = Client.forTestnet();
    const a = buildTokenAllowance({ client, ownerAccountId: USER, token: SAUCE, amount: 48_000_000n });
    const u = buildTokenToHbarSwap({ client, payerAccountId: USER, recipientEvmAddress: EVM, tokenIn: SAUCE, fee: 3000, amountIn: 48_000_000n, amountOutMinimumTinybar: 99n, deadlineSec: 1_900_000_000 });
    client.close();
    const txPayload = JSON.stringify([{ description: "allow", bytes: b64(a) }, { description: "sell", bytes: b64(u) }]);
    const d = decodeProposalPayload({ chain: "hedera-testnet", txPayload, payloadHash: sha(txPayload) });
    expect(d.steps[0]!.kind).toBe("TokenAllowance");
    expect(d.steps[0]!.calls[0]!.args).toEqual({ token: SAUCE, owner: USER, spender: SAUCER_TESTNET.router, amount: "48000000" });
    expect(d.steps[1]!.calls.map((c) => c.fn)).toEqual(["exactInput", "unwrapWHBAR"]);
    expect(d.steps[1]!.calls[0]!.args.path).toBe(`${SAUCE} -(0.3%)-> ${SAUCER_TESTNET.whbarToken}`);
    expect(d.steps[1]!.calls[0]!.args.recipient!.toLowerCase()).toBe(`0x${"0".repeat(40 - 6)}${(1414040).toString(16)}`); // router holds WHBAR
    expect(d.steps[1]!.calls[1]!.args).toMatchObject({ amountMinimum: "99" });
    expect(d.steps[1]!.calls[1]!.args.recipient!.toLowerCase()).toBe(EVM);
  });

  it("decodes Sepolia approve + buy calldata", () => {
    const market = "0x1111111111111111111111111111111111111111";
    const txPayload = JSON.stringify([buildUsdcApprove(market, 5_000_000n), buildMarketBuy(market, 3, true, 5_000_000n, 12_000_000n)]);
    const d = decodeProposalPayload({ chain: "sepolia", txPayload, payloadHash: sha(txPayload) });
    expect(d.steps[0]!.calls[0]).toEqual({ fn: "approve", args: { spender: market, amount: "5000000" } });
    expect(d.steps[1]!.calls[0]).toEqual({ fn: "buy", args: { id: "3", yes: "true", collateralIn: "5000000", minShares: "12000000" } });
  });

  it("flags a payload that does not match its approved hash", () => {
    const txPayload = JSON.stringify([buildMarketBuy("0x1111111111111111111111111111111111111111", 0, false, 1n, 1n)]);
    expect(decodeProposalPayload({ chain: "sepolia", txPayload, payloadHash: sha(txPayload + " ") }).hashOk).toBe(false);
  });
});
