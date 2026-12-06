import { createWalletClient, http, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { STATUS_KEY, dnsEncode, encodeStatus, type AgentIdentity, type AgentStatus } from "./agents";
import { PERMISSIONED_RESOLVER_ABI } from "./contracts";
import { resolveAddr } from "./read";

export type StatusWrite = { written: boolean; reason: string; hash?: Hex };

/**
 * Publishes an agent's own agent.status record, signed by the agent's scoped key. The key can
 * only write that one key on that one resolver, so a leaked key can't touch funds or other agents.
 * Rate-limited: writes when the state changes or `minIntervalSec` has passed, never more often.
 */
export class EnsStatusUpdater {
  private lastWrite = 0;
  private lastState: AgentStatus["state"] | null = null;
  private resolver: Address | null = null;
  private readonly account;

  constructor(
    private readonly client: PublicClient,
    readonly agent: AgentIdentity,
    key: Hex,
    private readonly opts: { rpcUrl?: string; minIntervalSec?: number; now?: () => number } = {},
  ) {
    this.account = privateKeyToAccount(key);
  }

  get address() {
    return this.account.address;
  }

  /** Whether a write is due for `state` at `nowSec` (exposed for tests). */
  due(state: AgentStatus["state"], nowSec: number): boolean {
    return state !== this.lastState || nowSec - this.lastWrite >= (this.opts.minIntervalSec ?? 1800);
  }

  async update(status: Omit<AgentStatus, "updatedAt">): Promise<StatusWrite> {
    const now = Math.floor((this.opts.now?.() ?? Date.now()) / 1000);
    if (!this.due(status.state, now)) return { written: false, reason: "rate-limited" };
    this.resolver ??= (await resolveAddr(this.client, this.agent.name)).resolver;
    if (!this.resolver) return { written: false, reason: `${this.agent.name} does not resolve` };

    const value = encodeStatus({ ...status, lastAction: status.lastAction?.slice(0, 200) ?? null, updatedAt: now });
    const req = { address: this.resolver, abi: PERMISSIONED_RESOLVER_ABI, functionName: "setText", args: [dnsEncode(this.agent.name), STATUS_KEY, value], account: this.account } as const;
    try {
      // Simulate first: a revoked key fails here for free instead of burning gas on a revert.
      const { request } = await this.client.simulateContract(req);
      const wallet = createWalletClient({ account: this.account, chain: sepolia, transport: http(this.opts.rpcUrl) });
      const hash = await wallet.writeContract(request);
      const r = await this.client.waitForTransactionReceipt({ hash });
      if (r.status !== "success") return { written: false, reason: "reverted", hash };
      this.lastWrite = now;
      this.lastState = status.state;
      return { written: true, reason: "ok", hash };
    } catch (e) {
      // Back off after a rejection too, so a revoked key isn't retried every tick.
      this.lastWrite = now;
      this.lastState = status.state;
      return { written: false, reason: (e as Error).message.split("\n")[0] ?? "failed" };
    }
  }
}
