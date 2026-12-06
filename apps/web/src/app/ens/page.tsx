import { PageHeader, Panel } from "@/components/ui";
import { EnsDirectory, EnsPermissions } from "@/components/EnsDirectory";
import { SEPOLIA } from "@tradynt/shared";

const STEPS = [
  "Register tradynt.eth with the ENSv2 ETHRegistrar (commit → wait → register, paid in Sepolia test USDC).",
  "Deploy a subname registry for tradynt.eth and attach it with setSubregistry.",
  "Register momentum, news and risk subnames, each with its own PermissionedResolver.",
  "Publish agent records: description, capabilities, endpoints (A2A/MCP), supported chains, payment assets, status.",
  "Grant each agent key permission to update only its own status/endpoint records, then show a blocked write on another agent's record and a revoke.",
  "Agent wallets sign an EIP-712 consent message; the directory verifies the signature before showing a wallet as linked.",
];

export default function EnsPage() {
  return (
    <>
      <PageHeader title="ENS Identity" subtitle="ENSv2 on Ethereum Sepolia" />
      <div className="grid lg:grid-cols-2 gap-4">
        <Panel title="Registration flow">
          <ol className="space-y-2 text-sm list-decimal pl-5">{STEPS.map((s) => <li key={s} className="leading-snug">{s}</li>)}</ol>
        </Panel>
        <Panel title="ENSv2 contracts (Sepolia)">
          <dl className="text-xs space-y-1.5">
            {Object.entries(SEPOLIA.ensV2).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="num"><a className="hover:text-accent" href={`${SEPOLIA.explorer}/address/${v}`} target="_blank" rel="noreferrer">{v}</a></dd></div>
            ))}
          </dl>
        </Panel>
      </div>
      <Panel title="Permissions (Enhanced Access Control)" className="mt-4">
        <EnsPermissions />
      </Panel>
      <div className="mt-4">
        <EnsDirectory />
      </div>
    </>
  );
}
