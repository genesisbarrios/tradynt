import { Badge, PageHeader, Panel } from "@/components/ui";

const AGENTS = [
  {
    name: "momentum.tradynt.eth", role: "Momentum Trader", network: "Hedera testnet",
    capabilities: ["market-data:saucerswap", "indicators:ema,rsi,atr,volume", "propose:swap"],
    does: "Reads SaucerSwap mainnet hourly candles, computes EMA20/50, RSI14, ATR14 and volume ratio, asks Claude to explain the setup, and proposes HBAR↔SAUCE swaps on testnet.",
  },
  {
    name: "news.tradynt.eth", role: "News Trader", network: "Ethereum Sepolia",
    capabilities: ["news:gdelt,rss", "markets:polymarket-read", "propose:binary-position"],
    does: "Reads breaking news, matches it to Polymarket questions, estimates YES/NO probability with Claude, and proposes positions on Tradynt's Sepolia market when the edge clears fees.",
  },
  {
    name: "risk.tradynt.eth", role: "Risk Engine", network: "Shared",
    capabilities: ["risk:evaluate", "risk:kill-switch"],
    does: "Deterministic checks on every proposal (allocation, exposure, drawdown, slippage, impact, confidence, freshness, liquidity, duplicates, cooldown). No AI; its verdict is final.",
  },
];

export default function AgentsPage() {
  return (
    <>
      <PageHeader title="AI Agents" subtitle="Each agent gets an ENSv2 subname on Sepolia with its own resolver and scoped permissions" />
      <div className="grid lg:grid-cols-3 gap-4">
        {AGENTS.map((a) => (
          <Panel key={a.name} title={a.role} right={<Badge tone="warn">ENS not registered yet</Badge>}>
            <div className="num text-sm mb-2">{a.name}</div>
            <p className="text-sm text-muted leading-snug mb-3">{a.does}</p>
            <div className="text-xs text-muted mb-1">Network</div>
            <div className="text-sm mb-3">{a.network}</div>
            <div className="text-xs text-muted mb-1">Capabilities</div>
            <div className="flex flex-wrap gap-1">{a.capabilities.map((c) => <Badge key={c}>{c}</Badge>)}</div>
          </Panel>
        ))}
      </div>
      <p className="text-xs text-muted mt-4">Names shown are the planned subnames. They appear as registered only after a real Sepolia registration; until then nothing on this page is presented as an on-chain identity.</p>
    </>
  );
}
