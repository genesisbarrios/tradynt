import Link from "next/link";

const STEPS = [
  { n: "01", title: "Agents propose", body: "AI agents read live market data and news, then turn a setup into a trade proposal with its reasoning attached." },
  { n: "02", title: "Risk engine checks", body: "A deterministic risk engine runs every proposal through allocation, exposure, drawdown, slippage, liquidity, freshness and cooldown checks. Its verdict is final." },
  { n: "03", title: "You sign", body: "Passing trades wait on the approval page, decoded so you can see exactly what you're signing. Nothing executes until you sign it in your own wallet." },
];

const AGENTS = [
  { name: "momentum.tradynt.eth", role: "Momentum Trader", chain: "Hedera testnet", body: "SaucerSwap hourly candles → EMA20/50, RSI14, ATR14, volume ratio → HBAR↔SAUCE swap proposals." },
  { name: "news.tradynt.eth", role: "News Trader", chain: "Ethereum Sepolia", body: "Breaking news matched to Polymarket questions → YES/NO positions on Tradynt's Sepolia market. Tops up USDC through Uniswap." },
  { name: "risk.tradynt.eth", role: "Risk Engine", chain: "Shared", body: "No AI. Fixed rules on every proposal, plus an owner-signed emergency stop." },
];

const PARTNERS = [
  { name: "Hedera", body: "SaucerSwap swaps signed in HashPack, and an HCS audit trail: every decision, check, approval and submission is hashed to a public topic." },
  { name: "ENSv2", body: "Each agent is a subname of tradynt.eth with its own resolver, ENSIP-26 records, signed wallet consent and key-scoped permissions." },
  { name: "Uniswap", body: "Collateral swaps through the Uniswap API, with exact-amount approvals and calldata decoded before you sign." },
];

export default function Landing() {
  return (
    <div className="w-full">
      <header className="max-w-6xl mx-auto px-6 py-5 flex items-center justify-between">
        <div className="text-lg font-semibold tracking-tight">Tradynt</div>
        <Link href="/dashboard" className="text-sm rounded-md border border-line px-4 py-2 hover:border-accent hover:text-accent">Open app</Link>
      </header>

      <section className="max-w-6xl mx-auto px-6 pt-16 pb-20">
        <div className="text-xs uppercase tracking-widest text-accent mb-4">Multi-agent trading · testnet</div>
        <h1 className="text-4xl md:text-6xl font-semibold tracking-tight leading-[1.05] max-w-4xl">
          AI agents find the trades.<br />
          <span className="text-muted">You sign every one.</span>
        </h1>
        <p className="mt-6 text-lg text-muted max-w-2xl leading-relaxed">
          Tradynt runs trading agents on Hedera and Ethereum. They have ENS identities and pass through a deterministic risk engine. The AI never holds a trading key: every transaction is approved and signed in your own wallet.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/dashboard" className="rounded-md bg-accent text-bg font-medium px-5 py-2.5 hover:opacity-90">Open the dashboard</Link>
          <Link href="/agents" className="rounded-md border border-line px-5 py-2.5 hover:border-accent hover:text-accent">Meet the agents</Link>
        </div>
      </section>

      <section className="border-t border-line bg-panel">
        <div className="max-w-6xl mx-auto px-6 py-16 grid md:grid-cols-3 gap-8">
          {STEPS.map((s) => (
            <div key={s.n}>
              <div className="num text-accent text-sm mb-2">{s.n}</div>
              <h2 className="text-xl font-semibold mb-2">{s.title}</h2>
              <p className="text-sm text-muted leading-relaxed">{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-6 py-16">
        <h2 className="text-2xl font-semibold mb-6">The agents</h2>
        <div className="grid md:grid-cols-3 gap-4">
          {AGENTS.map((a) => (
            <div key={a.name} className="rounded-lg border border-line bg-panel p-5">
              <div className="flex items-center justify-between mb-1">
                <div className="font-semibold">{a.role}</div>
                <div className="text-xs text-muted">{a.chain}</div>
              </div>
              <div className="num text-xs text-accent mb-3">{a.name}</div>
              <p className="text-sm text-muted leading-relaxed">{a.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="border-t border-line">
        <div className="max-w-6xl mx-auto px-6 py-16">
          <h2 className="text-2xl font-semibold mb-6">Built on</h2>
          <div className="grid md:grid-cols-3 gap-8">
            {PARTNERS.map((p) => (
              <div key={p.name}>
                <div className="font-semibold mb-2">{p.name}</div>
                <p className="text-sm text-muted leading-relaxed">{p.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="border-t border-line bg-panel">
        <div className="max-w-6xl mx-auto px-6 py-14 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <h2 className="text-2xl font-semibold">See it run</h2>
            <p className="text-sm text-muted mt-1">Live signals, pending approvals, the risk log and every decision, replayable.</p>
          </div>
          <Link href="/dashboard" className="rounded-md bg-accent text-bg font-medium px-5 py-2.5 hover:opacity-90 self-start md:self-auto">Open the dashboard</Link>
        </div>
      </section>

      <footer className="max-w-6xl mx-auto px-6 py-8 text-xs text-muted">
        Testnet only (Hedera testnet, Ethereum Sepolia). Not financial advice. Built for ETHGlobal Agentic Markets 2026.
      </footer>
    </div>
  );
}
