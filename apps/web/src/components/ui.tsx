import type { ReactNode } from "react";

export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <div className="mb-6 flex items-end justify-between gap-4 flex-wrap">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-sm text-muted mt-1">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

export function Panel({ title, children, right, className = "" }: { title?: string; children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-md border border-line bg-panel ${className}`}>
      {title && (
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted">{title}</h2>
          {right}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Stat({ label, value, tone, hint }: { label: string; value: ReactNode; tone?: "up" | "down" | "warn"; hint?: string }) {
  const color = tone === "up" ? "text-up" : tone === "down" ? "text-down" : tone === "warn" ? "text-warn" : "text-fg";
  return (
    <div className="rounded-md border border-line bg-panel px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={`num mt-1 text-lg ${color}`}>{value}</div>
      {hint && <div className="text-xs text-muted mt-0.5">{hint}</div>}
    </div>
  );
}

export function Badge({ children, tone = "muted" }: { children: ReactNode; tone?: "up" | "down" | "warn" | "muted" | "accent" }) {
  const map = {
    up: "text-up border-up/40 bg-up/10",
    down: "text-down border-down/40 bg-down/10",
    warn: "text-warn border-warn/40 bg-warn/10",
    accent: "text-accent border-accent/40 bg-accent/10",
    muted: "text-muted border-line bg-panel-2",
  } as const;
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${map[tone]}`}>{children}</span>;
}

/** Honest placeholder for parts that aren't wired up yet. Never shows fake data. */
export function NotConnected({ what, needs }: { what: string; needs: string }) {
  return (
    <div className="rounded-md border border-dashed border-line px-4 py-6 text-center">
      <div className="text-sm text-fg">{what}: not connected yet</div>
      <div className="text-xs text-muted mt-1">{needs}</div>
    </div>
  );
}

export const signalTone = (s: string) => (s === "BUY" || s === "bullish" ? "up" : s === "SELL" || s === "bearish" ? "down" : s === "high_volatility" ? "warn" : "muted");
