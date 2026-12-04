import { NotConnected, PageHeader, Panel } from "@/components/ui";

const STAGES = ["Market conditions", "Headlines", "AI analysis", "Signal", "Risk checks", "Human approval", "Transaction", "Outcome"];

export default function ReplayPage() {
  return (
    <>
      <PageHeader title="Decision Replay" subtitle="Rebuild any trade step by step and verify each record against its hash on Hedera" />
      <Panel title="Stages">
        <div className="flex flex-wrap gap-2 text-xs">{STAGES.map((s, i) => <span key={s} className="rounded border border-line px-2 py-1 text-muted">{i + 1}. {s}</span>)}</div>
      </Panel>
      <Panel title="Decisions" className="mt-4">
        <NotConnected what="Replay" needs="Available once decisions are stored in Supabase and hashed to the audit topic." />
      </Panel>
    </>
  );
}
