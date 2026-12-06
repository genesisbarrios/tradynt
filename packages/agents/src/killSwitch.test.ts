import { describe, expect, it } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { killSwitchMessage, parseKillSwitchRequest, verifyKillSwitchRequest } from "./killSwitch";

const owner = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const NOW = 1_796_400_000;

const signed = async (signer = owner, active = true, reason = "test", issuedAt = NOW) => ({
  active, reason, issuedAt, signature: await signer.signMessage({ message: killSwitchMessage(active, reason, issuedAt) }),
});

describe("kill switch authorization", () => {
  it("accepts a fresh message signed by the owner", async () => {
    expect(await verifyKillSwitchRequest(await signed(), owner.address, NOW + 10)).toBeNull();
  });

  it("rejects another wallet", async () => {
    expect(await verifyKillSwitchRequest(await signed(other), owner.address, NOW)).toMatch(/owner/);
  });

  it("rejects a stale signature", async () => {
    expect(await verifyKillSwitchRequest(await signed(), owner.address, NOW + 301)).toMatch(/too old/);
  });

  it("rejects a signature reused for the opposite action", async () => {
    const s = await signed(owner, true);
    expect(await verifyKillSwitchRequest({ ...s, active: false }, owner.address, NOW)).toMatch(/owner/);
  });

  it("refuses everything when no owner is configured", async () => {
    expect(await verifyKillSwitchRequest(await signed(), undefined, NOW)).toMatch(/SEPOLIA_USER_ADDRESS/);
  });

  it("validates the request body", () => {
    expect(parseKillSwitchRequest({ active: "yes" })).toMatch(/active/);
    expect(parseKillSwitchRequest({ active: true, reason: "x", issuedAt: 1, signature: "0xab" })).toEqual({ active: true, reason: "x", issuedAt: 1, signature: "0xab" });
  });
});
