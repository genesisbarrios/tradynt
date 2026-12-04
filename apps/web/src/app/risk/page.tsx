import { DEFAULT_RISK_CONFIG } from "@tradynt/risk";
import { NotConnected, PageHeader, Panel } from "@/components/ui";

const ROWS: [string, string][] = [
  ["Max trade allocation", `${DEFAULT_RISK_CONFIG.maxTradeAllocationPct}% of portfolio`],
  ["Max portfolio exposure", `${DEFAULT_RISK_CONFIG.maxPortfolioExposurePct}%`],
  ["Max daily drawdown", `${DEFAULT_RISK_CONFIG.maxDailyDrawdownPct}%`],
  ["Max slippage", `${DEFAULT_RISK_CONFIG.maxSlippagePct}%`],
  ["Max price impact", `${DEFAULT_RISK_CONFIG.maxPriceImpactPct}%`],
  ["Min AI confidence", `${DEFAULT_RISK_CONFIG.minConfidence}/100`],
  ["Max market-data age", `${DEFAULT_RISK_CONFIG.maxDataAgeSec}s`],
  ["Quote expiry", `${DEFAULT_RISK_CONFIG.maxQuoteAgeSec}s`],
  ["Max trades per day", String(DEFAULT_RISK_CONFIG.maxDailyTrades)],
  ["Loss cooldown", `${DEFAULT_RISK_CONFIG.lossCooldownCount} losses → ${DEFAULT_RISK_CONFIG.lossCooldownSec / 3600}h pause`],
  ["Duplicate window", `${DEFAULT_RISK_CONFIG.duplicateWindowSec / 60} min`],
  ["Min liquidity", `$${DEFAULT_RISK_CONFIG.minLiquidityUsd.toLocaleString()}`],
];

export default function RiskPage() {
  return (
    <>
      <PageHeader title="Risk Center" subtitle="Deterministic rules shared by every agent. The AI cannot override them, and missing data blocks the trade." />
      <div className="grid lg:grid-cols-2 gap-4">
        <Panel title="Active limits (development defaults)">
          <dl className="text-sm divide-y divide-line">
            {ROWS.map(([k, v]) => <div key={k} className="flex justify-between py-2"><dt className="text-muted">{k}</dt><dd className="num">{v}</dd></div>)}
          </dl>
        </Panel>
        <div className="space-y-4">
          <Panel title="Emergency stop">
            <NotConnected what="Kill switch" needs="Stored in Supabase (kill_switch table); checked when a trade is proposed and again before it's submitted." />
          </Panel>
          <Panel title="Recent risk checks">
            <NotConnected what="Risk check log" needs="Every evaluation is saved with all checks and the config used." />
          </Panel>
        </div>
      </div>
    </>
  );
}
