import { describe, expect, it } from "vitest";
import { decodeFunctionData, keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { AGENTS, PARENT_NAME, agentRecords, dnsEncode, parseStatus, setEthAddressCall, statusSetter, textResource } from "./agents";
import { signConsent, verifyConsent } from "./consent";
import { PERMISSIONED_RESOLVER_ABI, RESOLVER_OWNER_ROLES, RESOLVER_ROLES } from "./contracts";

// Hardhat's public default dev accounts #1 and #2 (well-known test keys, never funded on real networks).
const KEY_A = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const KEY_B = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;

describe("dnsEncode", () => {
  it("encodes labels with length prefixes and a terminating zero", () => {
    expect(dnsEncode("news.tradynt.eth")).toBe("0x046e6577730774726164796e74036574680" + "0");
  });
  it("rejects empty or oversized labels", () => {
    expect(() => dnsEncode("x".repeat(256) + ".eth")).toThrow();
  });
});

describe("records", () => {
  it("uses ENSIP-26 keys and per-agent endpoints", () => {
    const news = AGENTS.find((a) => a.id === "news")!;
    const r = Object.fromEntries(agentRecords(news, { baseUrl: "https://x.test" }));
    expect(r["agent-endpoint[a2a]"]).toBe(`https://x.test/api/agents/news.${PARENT_NAME}/agent-card`);
    expect(r["agent-context"]).toContain(news.description);
    expect(JSON.parse(r["agent.supportedChains"]!)).toEqual(["eip155:11155111"]);
    expect(r["agent.status"]).toBeUndefined();
  });
  it("status setter is a setText for agent.status on that name", () => {
    const d = decodeFunctionData({ abi: PERMISSIONED_RESOLVER_ABI, data: statusSetter("news.tradynt.eth") });
    expect(d.functionName).toBe("setText");
    expect(d.args).toEqual([dnsEncode("news.tradynt.eth"), "agent.status", ""]);
  });
  it("setAddress uses coinType 60 and raw address bytes", () => {
    const a = privateKeyToAccount(KEY_A).address;
    const d = decodeFunctionData({ abi: PERMISSIONED_RESOLVER_ABI, data: setEthAddressCall("news.tradynt.eth", a) });
    expect(d.args?.[1]).toBe(60n);
    expect((d.args?.[2] as string).toLowerCase()).toBe(a.toLowerCase());
  });
  it("text resource is keccak256 of the key", () => {
    expect(textResource("agent.status")).toBe(BigInt(keccak256(stringToBytes("agent.status"))));
  });
  it("parses status and ignores junk", () => {
    expect(parseStatus('{"state":"running","lastTick":5,"lastAction":null,"updatedAt":6}')?.lastTick).toBe(5);
    expect(parseStatus("nope")).toBeNull();
    expect(parseStatus(null)).toBeNull();
  });
});

describe("roles", () => {
  it("owner roles include SET_TEXT and its admin bit, so the owner can grant per-key setters", () => {
    expect(RESOLVER_OWNER_ROLES & RESOLVER_ROLES.SET_TEXT).toBe(RESOLVER_ROLES.SET_TEXT);
    expect(RESOLVER_OWNER_ROLES & (RESOLVER_ROLES.SET_TEXT << 128n)).toBe(RESOLVER_ROLES.SET_TEXT << 128n);
  });
});

describe("consent", () => {
  const a = privateKeyToAccount(KEY_A);
  const b = privateKeyToAccount(KEY_B);
  const name = "news.tradynt.eth";

  it("accepts a signature from the wallet in the addr record", async () => {
    const c = await signConsent(a, name, 11155111, 1_700_000_000);
    const r = await verifyConsent(name, JSON.stringify(c), a.address, 11155111);
    expect(r.ok).toBe(true);
  });
  it("rejects consent signed for another name", async () => {
    const c = await signConsent(a, "momentum.tradynt.eth", 11155111, 1);
    expect((await verifyConsent(name, JSON.stringify(c), a.address, 11155111)).ok).toBe(false);
  });
  it("rejects a record claiming a wallet that didn't sign", async () => {
    const c = await signConsent(a, name, 11155111, 1);
    const forged = { ...c, wallet: b.address };
    const r = await verifyConsent(name, JSON.stringify(forged), b.address, 11155111);
    expect(r.ok).toBe(false);
  });
  it("rejects when the addr record points elsewhere", async () => {
    const c = await signConsent(a, name, 11155111, 1);
    const r = await verifyConsent(name, JSON.stringify(c), b.address, 11155111);
    expect(r).toMatchObject({ ok: false, detail: expect.stringContaining("address record") });
  });
  it("rejects wrong chain, missing and malformed records", async () => {
    const c = await signConsent(a, name, 1, 1);
    expect((await verifyConsent(name, JSON.stringify(c), a.address, 11155111)).ok).toBe(false);
    expect((await verifyConsent(name, null, a.address, 11155111)).ok).toBe(false);
    expect((await verifyConsent(name, "{bad", a.address, 11155111)).ok).toBe(false);
  });
});

describe("status updater rate limit", () => {
  it("writes on state change or after the interval, not every tick", async () => {
    const { EnsStatusUpdater } = await import("./status");
    const u = new EnsStatusUpdater({} as never, AGENTS[1]!, KEY_A, { minIntervalSec: 1800 });
    expect(u.due("running", 1000)).toBe(true);
    (u as unknown as { lastWrite: number; lastState: string }).lastWrite = 1000;
    (u as unknown as { lastState: string }).lastState = "running";
    expect(u.due("running", 1500)).toBe(false);
    expect(u.due("paused", 1500)).toBe(true);
    expect(u.due("running", 2800)).toBe(true);
  });
});
