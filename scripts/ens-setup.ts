// ENSv2 (Sepolia) setup for tradynt.eth and its agent subnames. Every step is a real transaction
// from SEPOLIA_DEPLOYER_KEY (the name owner). Safe to re-run: each step checks chain state first.
//
//   pnpm spike scripts/ens-setup.ts            full setup (resolvers, registry, tradynt.eth, subnames, grants)
//   pnpm spike scripts/ens-setup.ts status     print what resolves right now
//   pnpm spike scripts/ens-setup.ts grant news    give news's key setText on agent.status (its own resolver only)
//   pnpm spike scripts/ens-setup.ts revoke news   take it away again (the agent's next update reverts)
//   pnpm spike scripts/ens-setup.ts probe         simulate each agent key writing every agent's status
import {
  createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, keccak256, parseEther, stringToBytes, toHex,
  zeroAddress, type Address, type Hex, type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { SEPOLIA } from "@tradynt/shared";
import {
  AGENTS, ETH_REGISTRAR_ABI, MOCK_USDC_ABI, PARENT_LABEL, PARENT_NAME, PERMISSIONED_REGISTRY_ABI, PERMISSIONED_RESOLVER_ABI,
  REGISTRY_OWNER_ROLES, RESOLVER_OWNER_ROLES, RESOLVER_ROLES, STATUS_KEY, SUBNAME_OWNER_ROLES, VERIFIABLE_FACTORY_ABI,
  agentRecords, encodeStatus, hasStatusRole, probeStatusWrite, readAllAgents, readParent, setEthAddressCall, setTextCall,
  signConsent, statusSetter, textResource, type AgentIdentity,
} from "@tradynt/ens";

const env = (k: string) => process.env[k]?.trim() || undefined;
const need = (k: string) => env(k) ?? fail(`${k} is not set in .env`);
function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const ens = SEPOLIA.ensV2;
const rpc = env("SEPOLIA_RPC_URL") ?? "https://ethereum-sepolia-rpc.publicnode.com";
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) }) as PublicClient;
const YEAR = 365n * 24n * 3600n;

const salt = (what: string) => BigInt(keccak256(stringToBytes(`tradynt:ens:${what}`)));
const agentKey = (a: AgentIdentity): PrivateKeyAccount | null => {
  const k = a.keyEnv ? env(a.keyEnv) : undefined;
  return k ? privateKeyToAccount(k as Hex) : null;
};

function ownerAccount() {
  return privateKeyToAccount(need("SEPOLIA_DEPLOYER_KEY") as Hex);
}

async function predicted(owner: Address, what: string): Promise<Address> {
  return pub.readContract({ address: ens.verifiableFactory as Address, abi: VERIFIABLE_FACTORY_ABI, functionName: "predictProxyAddress", args: [owner, salt(what)] });
}

const hasCode = async (a: Address) => ((await pub.getCode({ address: a })) ?? "0x") !== "0x";

function makeWriter(owner: PrivateKeyAccount) {
  const wallet = createWalletClient({ account: owner, chain: sepolia, transport: http(rpc) });
  return async function send(label: string, req: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[]; value?: bigint }) {
    const { request } = await pub.simulateContract({ ...req, account: owner } as never);
    const hash = await wallet.writeContract(request as never);
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") fail(`${label}: reverted (${hash})`);
    console.log(`  ✓ ${label}  ${hash}`);
    return r;
  };
}

async function deployProxy(send: ReturnType<typeof makeWriter>, owner: Address, what: string, impl: Address, data: Hex): Promise<Address> {
  const addr = await predicted(owner, what);
  if (await hasCode(addr)) {
    console.log(`  · ${what} already at ${addr}`);
    return addr;
  }
  await send(`deploy ${what}`, { address: ens.verifiableFactory as Address, abi: VERIFIABLE_FACTORY_ABI, functionName: "deployProxy", args: [impl, salt(what), data] });
  return addr;
}

async function setup() {
  const owner = ownerAccount();
  const send = makeWriter(owner);
  const baseUrl = need("TRADYNT_PUBLIC_URL").replace(/\/$/, "");
  console.log(`owner ${owner.address}  balance ${formatEther(await pub.getBalance({ address: owner.address }))} ETH`);

  // 1. One PermissionedResolver per agent (key-scoped roles are per resolver, not per name), records set in initialize().
  console.log("\nResolvers");
  const resolvers: Record<string, Address> = {};
  for (const a of AGENTS) {
    const key = agentKey(a);
    const now = Math.floor(Date.now() / 1000);
    const consent = key ? JSON.stringify(await signConsent(key, a.name, SEPOLIA.chainId, now)) : undefined;
    const status = encodeStatus({ state: "stopped", lastTick: 0, lastAction: null, updatedAt: now });
    const calls: Hex[] = agentRecords(a, { baseUrl, consent, status }).map(([k, v]) => setTextCall(a.name, k, v));
    if (key) calls.push(setEthAddressCall(a.name, key.address));
    const init = encodeFunctionData({ abi: PERMISSIONED_RESOLVER_ABI, functionName: "initialize", args: [[{ account: owner.address, roleBitmap: RESOLVER_OWNER_ROLES }], calls] });
    resolvers[a.id] = await deployProxy(send, owner.address, `resolver:${a.id}`, ens.permissionedResolverImpl as Address, init);
  }
  const parentInit = encodeFunctionData({
    abi: PERMISSIONED_RESOLVER_ABI, functionName: "initialize",
    args: [[{ account: owner.address, roleBitmap: RESOLVER_OWNER_ROLES }], [
      setTextCall(PARENT_NAME, "description", "Tradynt: AI trading agents that propose, a risk engine that checks, a human who signs."),
      setTextCall(PARENT_NAME, "url", `${baseUrl}/agents`),
      setEthAddressCall(PARENT_NAME, owner.address),
    ]],
  });
  const parentResolver = await deployProxy(send, owner.address, "resolver:parent", ens.permissionedResolverImpl as Address, parentInit);

  // 2. Subname registry for tradynt.eth.
  console.log("\nSubregistry");
  const regInit = encodeFunctionData({ abi: PERMISSIONED_REGISTRY_ABI, functionName: "initialize", args: [[{ account: owner.address, roleBitmap: REGISTRY_OWNER_ROLES }]] });
  const subregistry = await deployProxy(send, owner.address, "registry", ens.userRegistryImpl as Address, regInit);

  // 3. tradynt.eth via commit → wait → register, paid in the registrar's mock USDC.
  console.log(`\n${PARENT_NAME}`);
  let parent = await readParent(pub);
  if (parent.registered) {
    if (parent.owner?.toLowerCase() !== owner.address.toLowerCase()) fail(`${PARENT_NAME} is owned by ${parent.owner}, not the deployer.`);
    console.log(`  · already registered, expires ${new Date(parent.expiry! * 1000).toISOString()}`);
  } else {
    const registrar = ens.ethRegistrar as Address;
    const usdc = ens.mockUSDC as Address;
    if (!(await pub.readContract({ address: registrar, abi: ETH_REGISTRAR_ABI, functionName: "isAvailable", args: [PARENT_LABEL] }))) fail(`${PARENT_NAME} is not available.`);
    const [base, premium] = await pub.readContract({ address: registrar, abi: ETH_REGISTRAR_ABI, functionName: "getRegisterPrice", args: [PARENT_LABEL, YEAR, usdc] });
    const price = base + premium;
    if ((await pub.readContract({ address: usdc, abi: MOCK_USDC_ABI, functionName: "balanceOf", args: [owner.address] })) < price)
      await send(`mint ${price} mock USDC`, { address: usdc, abi: MOCK_USDC_ABI, functionName: "mint", args: [owner.address, price] });
    if ((await pub.readContract({ address: usdc, abi: MOCK_USDC_ABI, functionName: "allowance", args: [owner.address, registrar] })) < price)
      await send(`approve registrar for ${price}`, { address: usdc, abi: MOCK_USDC_ABI, functionName: "approve", args: [registrar, price] });

    const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const referrer = `0x${"0".repeat(64)}` as Hex;
    const commitment = await pub.readContract({ address: registrar, abi: ETH_REGISTRAR_ABI, functionName: "makeCommitment", args: [PARENT_LABEL, owner.address, secret, subregistry, parentResolver, YEAR, referrer] });
    await send("commit", { address: registrar, abi: ETH_REGISTRAR_ABI, functionName: "commit", args: [commitment] });
    const wait = Number(await pub.readContract({ address: registrar, abi: ETH_REGISTRAR_ABI, functionName: "MIN_COMMITMENT_AGE" })) + 15;
    console.log(`  … waiting ${wait}s for the commitment to mature`);
    await new Promise((r) => setTimeout(r, wait * 1000));
    await send(`register ${PARENT_NAME}`, { address: registrar, abi: ETH_REGISTRAR_ABI, functionName: "register", args: [PARENT_LABEL, owner.address, secret, subregistry, parentResolver, YEAR, usdc, referrer] });
    parent = await readParent(pub);
  }
  if (parent.subregistry?.toLowerCase() !== subregistry.toLowerCase()) fail(`${PARENT_NAME} points at subregistry ${parent.subregistry}, expected ${subregistry}.`);

  const [parentReg] = await pub.readContract({ address: subregistry, abi: PERMISSIONED_REGISTRY_ABI, functionName: "getParent" });
  if (parentReg.toLowerCase() !== (ens.ethRegistry as string).toLowerCase())
    await send("subregistry setParent", { address: subregistry, abi: PERMISSIONED_REGISTRY_ABI, functionName: "setParent", args: [ens.ethRegistry as Address, PARENT_LABEL] });

  // 4. Agent subnames, each pointing at its own resolver.
  console.log("\nSubnames");
  for (const a of AGENTS) {
    const id = await pub.readContract({ address: subregistry, abi: PERMISSIONED_REGISTRY_ABI, functionName: "findTokenId", args: [a.label] });
    const current = await pub.readContract({ address: subregistry, abi: PERMISSIONED_REGISTRY_ABI, functionName: "getOwner", args: [id] });
    if (current !== zeroAddress) {
      console.log(`  · ${a.name} already registered`);
      continue;
    }
    await send(`register ${a.name}`, {
      address: subregistry, abi: PERMISSIONED_REGISTRY_ABI, functionName: "register",
      args: [a.label, owner.address, zeroAddress, resolvers[a.id]!, SUBNAME_OWNER_ROLES, BigInt(parent.expiry!)],
    });
  }

  // 5. Agent keys: gas for status updates, and the key-scoped setter on their own resolver only.
  console.log("\nAgent keys");
  for (const a of AGENTS) {
    const key = agentKey(a);
    if (!key) {
      if (a.keyEnv) console.log(`  · ${a.keyEnv} not set; ${a.name} gets no status key`);
      continue;
    }
    if ((await pub.getBalance({ address: key.address })) < parseEther("0.005")) {
      const wallet = createWalletClient({ account: owner, chain: sepolia, transport: http(rpc) });
      const hash = await wallet.sendTransaction({ to: key.address, value: parseEther("0.01") });
      await pub.waitForTransactionReceipt({ hash });
      console.log(`  ✓ fund ${a.id} key 0.01 ETH  ${hash}`);
    }
    await grant(a, owner, send);
  }

  console.log("\nResolved:");
  await status();
}

async function grant(a: AgentIdentity, owner: PrivateKeyAccount, send = makeWriter(owner)) {
  const key = agentKey(a) ?? fail(`${a.keyEnv ?? a.id} has no key`);
  const resolver = await predicted(owner.address, `resolver:${a.id}`);
  if (await hasStatusRole(pub, resolver, key.address)) return console.log(`  · ${a.id} key already holds ${STATUS_KEY}`);
  await send(`grant ${a.id} key setText(${STATUS_KEY})`, { address: resolver, abi: PERMISSIONED_RESOLVER_ABI, functionName: "grantSetterRoles", args: [statusSetter(a.name), key.address] });
}

async function revoke(a: AgentIdentity, owner: PrivateKeyAccount) {
  const key = agentKey(a) ?? fail(`${a.keyEnv ?? a.id} has no key`);
  const resolver = await predicted(owner.address, `resolver:${a.id}`);
  await makeWriter(owner)(`revoke ${a.id} key setText(${STATUS_KEY})`, {
    address: resolver, abi: PERMISSIONED_RESOLVER_ABI, functionName: "revokeRoles", args: [textResource(STATUS_KEY), RESOLVER_ROLES.SET_TEXT, key.address],
  });
}

async function status() {
  const parent = await readParent(pub);
  console.log(`${PARENT_NAME}: ${parent.registered ? `owner ${parent.owner}, subregistry ${parent.subregistry}` : "not registered"}`);
  for (const v of await readAllAgents(pub)) {
    console.log(`  ${v.agent.name}: ${v.resolved ? `resolver ${v.resolver}, addr ${v.addr ?? "-"}` : "does not resolve"}`);
    if (!v.resolved) continue;
    console.log(`    consent: ${v.consent.ok ? "verified" : "not verified"} (${v.consent.detail})`);
    console.log(`    status: ${v.records[STATUS_KEY] ?? "-"}`);
  }
}

async function probe() {
  const views = await readAllAgents(pub);
  for (const a of AGENTS) {
    const key = agentKey(a);
    if (!key) continue;
    for (const v of views) {
      if (!v.resolver) continue;
      const p = await probeStatusWrite(pub, key.address, { name: v.agent.name, resolver: v.resolver });
      console.log(`${a.id} key → ${v.agent.name}: ${p.allowed ? "ALLOWED" : "denied"} (${p.detail})`);
    }
  }
}

const [cmd = "setup", arg] = process.argv.slice(2);
const pick = () => AGENTS.find((a) => a.id === arg) ?? fail(`Unknown agent "${arg}" (momentum | news)`);
if (cmd === "setup") await setup();
else if (cmd === "status") await status();
else if (cmd === "probe") await probe();
else if (cmd === "grant") await grant(pick(), ownerAccount());
else if (cmd === "revoke") await revoke(pick(), ownerAccount());
else fail(`Unknown command "${cmd}"`);
