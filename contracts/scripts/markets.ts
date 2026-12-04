// Deploy Tradynt's BinaryMarket and mirror live Polymarket questions into it.
//
//   Sepolia (Circle test USDC as collateral; deployer needs Sepolia ETH + USDC for liquidity):
//     ACTION=deploy pnpm exec hardhat run scripts/markets.ts --network sepolia
//     ACTION=mirror BINARY_MARKET_ADDRESS=0x.. POLYMARKET_IDS=123,456 LIQUIDITY_USDC=25 \
//       pnpm exec hardhat run scripts/markets.ts --network sepolia
//   Local dry run (in-process chain, mintable test collateral):
//     ACTION=all POLYMARKET_IDS=123 pnpm exec hardhat run scripts/markets.ts
//
// Each mirrored market copies the question, the live YES price (as the starting price) and the end
// date from Polymarket's read-only API. Markets already mirrored (same Polymarket id) are skipped.
import { network } from "hardhat";
import { parseUnits, type Address } from "viem";
import { getMarket } from "@tradynt/market-data";
import { SEPOLIA } from "@tradynt/shared";

const env = process.env;
const action = env.ACTION ?? "all";
const { viem, networkName } = await network.getOrCreate();
const [deployer] = await viem.getWalletClients();
const pub = await viem.getPublicClient();
const onSepolia = networkName === "sepolia";
console.log(`network ${networkName} · deployer ${deployer!.account.address}`);

async function deploy(): Promise<Address> {
  let collateral: Address;
  if (onSepolia) {
    collateral = SEPOLIA.tokens.USDC as Address;
  } else {
    const t = await viem.deployContract("TestUSDC");
    await t.write.mint([deployer!.account.address, parseUnits("100000", 6)]);
    collateral = t.address;
    console.log(`local test collateral ${collateral}`);
  }
  const m = await viem.deployContract("BinaryMarket", [collateral, deployer!.account.address]);
  console.log(`BinaryMarket ${m.address} (collateral ${collateral})`);
  console.log(`-> set BINARY_MARKET_ADDRESS=${m.address}`);
  return m.address;
}

async function mirror(address: Address) {
  const ids = [...new Set((env.POLYMARKET_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) throw new Error("POLYMARKET_IDS is empty");
  const liquidity = parseUnits(env.LIQUIDITY_USDC ?? "25", 6);
  const m = await viem.getContractAt("BinaryMarket", address);
  const token = await viem.getContractAt("TestUSDC", (await m.read.collateral()) as Address); // ERC20 surface only

  const count = Number(await m.read.marketCount());
  const existing = new Set<string>();
  for (let i = 0; i < count; i++) existing.add((await m.read.getMarket([BigInt(i)])).referenceId);

  const now = Math.floor(Date.now() / 1000);
  for (const id of ids) {
    if (existing.has(id)) { console.log(`skip ${id}: already mirrored`); continue; }
    const pm = await getMarket(id);
    const closesAt = Math.floor(Date.parse(pm.endDate) / 1000);
    if (pm.yesPrice === null || pm.yesPrice < 0.01 || pm.yesPrice > 0.99) { console.log(`skip ${id}: YES price ${pm.yesPrice} outside 1-99%`); continue; }
    if (!Number.isFinite(closesAt) || closesAt <= now + 3600) { console.log(`skip ${id}: ends ${pm.endDate}`); continue; }

    const balance = await token.read.balanceOf([deployer!.account.address]);
    if (balance < liquidity) throw new Error(`Deployer holds ${Number(balance) / 1e6} USDC; needs ${Number(liquidity) / 1e6} per market`);
    await pub.waitForTransactionReceipt({ hash: await token.write.approve([address, liquidity]) }); // exact amount
    const priceE18 = BigInt(Math.round(pm.yesPrice * 1e6)) * 10n ** 12n;
    const hash = await m.write.createMarket([pm.question, pm.id, BigInt(closesAt), liquidity, priceE18]);
    await pub.waitForTransactionReceipt({ hash });
    existing.add(pm.id);
    const newId = Number(await m.read.marketCount()) - 1;
    const yes = Number(await m.read.yesPrice([BigInt(newId)])) / 1e18;
    console.log(`market #${newId}: "${pm.question}" · Polymarket ${pm.id} @ ${(pm.yesPrice * 100).toFixed(1)}% -> pool ${(yes * 100).toFixed(1)}% · closes ${pm.endDate} · tx ${hash}`);
  }
}

if (action === "deploy") await deploy();
else if (action === "mirror") {
  if (!env.BINARY_MARKET_ADDRESS) throw new Error("BINARY_MARKET_ADDRESS missing");
  await mirror(env.BINARY_MARKET_ADDRESS as Address);
} else if (action === "all") await mirror(await deploy());
else throw new Error(`Unknown ACTION ${action}`);
