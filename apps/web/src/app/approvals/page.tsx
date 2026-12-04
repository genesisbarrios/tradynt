import { NotConnected, PageHeader, Panel } from "@/components/ui";

export default function ApprovalsPage() {
  return (
    <>
      <PageHeader title="Approvals" subtitle="Review the exact transaction, then sign it in your own wallet. Agents never sign." />
      <Panel title="Pending">
        <NotConnected what="Approval queue" needs="Needs Supabase (proposals) and WalletConnect (HashPack + Sepolia wallet)." />
      </Panel>
      <Panel title="How approval works" className="mt-4">
        <ol className="text-sm space-y-2 list-decimal pl-5">
          <li>An agent proposes a trade. The risk engine checks it; failing proposals never reach this page.</li>
          <li>The proposal stores the exact unsigned transaction and its hash. This page decodes those bytes, not a summary.</li>
          <li>When you approve, the risk checks run again with a fresh quote. If anything changed or expired, the proposal is cancelled.</li>
          <li>You sign in HashPack (Hedera) or your browser wallet (Sepolia). The receipt is verified independently, then logged to the Hedera audit topic.</li>
        </ol>
      </Panel>
    </>
  );
}
