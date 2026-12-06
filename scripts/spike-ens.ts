// Read-only ENSv2 (Sepolia) check: is tradynt.eth available, what does it cost, and the
// registrar's commitment window. Usage: pnpm exec tsx scripts/spike-ens.ts [label]
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { sepolia } from "viem/chains";
import { SEPOLIA } from "@tradynt/shared";

const label = process.argv[2] ?? "tradynt";
const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });
const registrar = SEPOLIA.ensV2.ethRegistrar as Address;
const abi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
  "function MAX_COMMITMENT_AGE() view returns (uint64)",
  "function MIN_REGISTER_DURATION() view returns (uint64)",
  "function BENEFICIARY() view returns (address)",
]);
const read = <T>(functionName: string, args: unknown[] = []) =>
  client.readContract({ address: registrar, abi, functionName: functionName as never, args: args as never }) as Promise<T>;

const year = 365n * 24n * 3600n;
console.log("label:", label);
console.log("available:", await read<boolean>("isAvailable", [label]));
console.log("min commitment age (s):", await read<bigint>("MIN_COMMITMENT_AGE"));
console.log("max commitment age (s):", await read<bigint>("MAX_COMMITMENT_AGE"));
console.log("min duration (s):", await read<bigint>("MIN_REGISTER_DURATION"));
for (const [name, token] of [["ENS mock USDC", SEPOLIA.ensV2.mockUSDC], ["Circle USDC", SEPOLIA.tokens.USDC]] as const) {
  try {
    const [base, premium] = await read<[bigint, bigint]>("getRegisterPrice", [label, year, token]);
    console.log(`1 year in ${name} (${token}): base ${base} premium ${premium}`);
  } catch (e) {
    console.log(`1 year in ${name}: not accepted (${(e as Error).message.split("\n")[0]})`);
  }
}
