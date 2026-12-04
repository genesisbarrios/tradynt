import { NotConnected, PageHeader, Panel } from "@/components/ui";

export default function ActivityPage() {
  return (
    <>
      <PageHeader title="Activity" subtitle="Agent decisions, risk results, approvals and transactions, with their Hedera audit records" />
      <Panel title="Audit trail (Hedera Consensus Service)">
        <NotConnected what="Audit topic" needs="Created on your new Hedera testnet account (HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY in .env)." />
      </Panel>
    </>
  );
}
