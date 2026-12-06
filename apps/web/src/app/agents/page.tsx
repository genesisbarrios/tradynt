import { PageHeader } from "@/components/ui";
import { EnsDirectory } from "@/components/EnsDirectory";

export default function AgentsPage() {
  return (
    <>
      <PageHeader title="AI Agents" subtitle="Each agent is an ENSv2 subname on Sepolia with its own resolver and scoped permissions" />
      <EnsDirectory />
      <p className="text-xs text-muted mt-4">Everything above is read live from ENS records on Sepolia. A wallet is shown as linked only when its EIP-712 consent signature verifies and matches the name&apos;s address record.</p>
    </>
  );
}
