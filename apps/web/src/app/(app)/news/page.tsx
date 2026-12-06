"use client";

import { Badge, NotConnected, PageHeader, Panel } from "@/components/ui";
import { ago, fmt, useLive } from "@/lib/useLive";
import type { MarketsResponse, NewsResponse } from "@/lib/types";

export default function NewsPage() {
  const { data, error } = useLive<MarketsResponse>("/api/markets", 60_000);
  const news = useLive<NewsResponse>("/api/news", 120_000);

  return (
    <>
      <PageHeader
        title="News Trader"
        subtitle="news.tradynt.eth · reads breaking news, compares its probability with Polymarket, trades YES/NO on Tradynt's Sepolia market"
        right={data && <span className="text-xs text-muted">markets updated {ago(data.fetchedAt)}</span>}
      />
      {error && <div className="mb-4 rounded border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">Data error: {error}</div>}

      <div className="grid lg:grid-cols-3 gap-4 mb-4">
        <Panel title="Breaking news" right={news.data && <span className="text-xs text-muted">{news.data.items.length} stories · {ago(news.data.fetchedAt)}</span>}>
          {!news.data ? <div className="text-sm text-muted">Loading feeds…</div> : (
            <ul className="max-h-[420px] overflow-y-auto -mr-2 pr-2 divide-y divide-line">
              {news.data.items.map((n) => (
                <li key={n.url} className="py-2">
                  <a href={n.url} target="_blank" rel="noreferrer" className="text-sm leading-snug hover:text-accent">{n.title}</a>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                    <Badge tone={n.tier === 1 ? "accent" : "muted"}>{n.tier === 1 ? "official" : "news"}</Badge>
                    <span>{n.source}</span><span>·</span><span>{ago(n.publishedAt)}</span>
                  </div>
                </li>
              ))}
              {news.data.errors.map((e) => <li key={e.source} className="py-2 text-xs text-warn">{e.source}: {e.error}</li>)}
            </ul>
          )}
        </Panel>
        <Panel title="AI event analysis" className="lg:col-span-2">
          <NotConnected what="Event analysis" needs="Needs ANTHROPIC_API_KEY. Each estimate will show headline, source, time, matched market, probabilities, rationale and risks." />
        </Panel>
      </div>

      <Panel title="Reference markets" right={<Badge tone="accent">Polymarket · read-only</Badge>}>
        {!data ? <div className="text-sm text-muted">Loading…</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted text-left">
                <tr className="border-b border-line">
                  <th className="py-2 pr-4 font-medium">Question</th>
                  <th className="py-2 pr-4 font-medium text-right">YES</th>
                  <th className="py-2 pr-4 font-medium text-right">NO</th>
                  <th className="py-2 pr-4 font-medium text-right">Liquidity</th>
                  <th className="py-2 font-medium text-right">Ends</th>
                </tr>
              </thead>
              <tbody>
                {data.markets.slice(0, 40).map((m) => (
                  <tr key={m.id} className="border-b border-line/60 hover:bg-panel-2">
                    <td className="py-2 pr-4"><a href={m.url} target="_blank" rel="noreferrer" className="hover:text-accent">{m.question}</a></td>
                    <td className="py-2 pr-4 text-right num text-up">{fmt((m.yesPrice ?? 0) * 100, 1)}%</td>
                    <td className="py-2 pr-4 text-right num text-down">{fmt((1 - (m.yesPrice ?? 0)) * 100, 1)}%</td>
                    <td className="py-2 pr-4 text-right num">${fmt(m.liquidity, 0)}</td>
                    <td className="py-2 text-right text-muted text-xs">{m.endDate ? new Date(m.endDate).toLocaleDateString() : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-muted mt-3">Prices are Polymarket&apos;s, used only as the market-implied probability. Tradynt never trades on Polymarket; positions are opened on Tradynt&apos;s own Sepolia testnet market.</p>
          </div>
        )}
      </Panel>

      <Panel title="Positions" className="mt-4">
        <NotConnected what="Prediction positions" needs="The BinaryMarket contract is built and tested; it gets deployed to Sepolia once SEPOLIA_DEPLOYER_KEY is in .env." />
      </Panel>
    </>
  );
}
