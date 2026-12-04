"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  ["/", "Overview"],
  ["/momentum", "Momentum Trader"],
  ["/news", "News Trader"],
  ["/markets", "Markets"],
  ["/agents", "AI Agents"],
  ["/ens", "ENS Identity"],
  ["/approvals", "Approvals"],
  ["/risk", "Risk Center"],
  ["/activity", "Activity"],
  ["/replay", "Decision Replay"],
  ["/settings", "Settings"],
] as const;

export function Sidebar() {
  const path = usePathname();
  return (
    <aside className="hidden md:flex w-56 shrink-0 flex-col border-r border-line bg-panel">
      <div className="px-5 py-5 border-b border-line">
        <div className="text-lg font-semibold tracking-tight">Tradynt</div>
        <div className="text-xs text-muted">Testnet · human-approved</div>
      </div>
      <nav className="flex-1 py-3">
        {NAV.map(([href, label]) => {
          const active = href === "/" ? path === "/" : path.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={`block px-5 py-2 text-sm ${active ? "bg-panel-2 text-fg border-l-2 border-accent" : "text-muted hover:text-fg hover:bg-panel-2 border-l-2 border-transparent"}`}
            >
              {label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
