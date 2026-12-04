import { HEDERA_MAINNET_DATA, HEDERA_TESTNET, POLYMARKET, SEPOLIA } from "@tradynt/shared";
import { PageHeader, Panel } from "@/components/ui";

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between gap-3 py-1.5"><dt className="text-muted">{k}</dt><dd className="num text-right break-all">{v}</dd></div>
);

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" subtitle="Networks and contracts in use" />
      <div className="grid lg:grid-cols-2 gap-4">
        <Panel title="Hedera testnet (execution)">
          <dl className="text-xs divide-y divide-line">
            <Row k="SaucerSwap V2 router" v={HEDERA_TESTNET.saucerV2SwapRouter} />
            <Row k="SaucerSwap API" v={HEDERA_TESTNET.saucerApi} />
            <Row k="WHBAR token" v={HEDERA_TESTNET.tokens.WHBAR.id} />
            <Row k="SAUCE token" v={HEDERA_TESTNET.tokens.SAUCE.id} />
            <Row k="Mirror node" v={HEDERA_TESTNET.mirrorNode} />
          </dl>
        </Panel>
        <Panel title="Hedera mainnet (read-only signals)">
          <dl className="text-xs divide-y divide-line">
            <Row k="SaucerSwap API" v={HEDERA_MAINNET_DATA.saucerApi} />
            <Row k="SAUCE token" v={HEDERA_MAINNET_DATA.tokens.SAUCE.id} />
            <Row k="WHBAR token" v={HEDERA_MAINNET_DATA.tokens.WHBAR.id} />
          </dl>
        </Panel>
        <Panel title="Ethereum Sepolia">
          <dl className="text-xs divide-y divide-line">
            <Row k="Chain ID" v={String(SEPOLIA.chainId)} />
            <Row k="Uniswap Universal Router 2.1.2" v={SEPOLIA.uniswap.universalRouter} />
            <Row k="WETH" v={SEPOLIA.tokens.WETH} />
            <Row k="USDC (Circle)" v={SEPOLIA.tokens.USDC} />
          </dl>
        </Panel>
        <Panel title="Reference data">
          <dl className="text-xs divide-y divide-line">
            <Row k="Polymarket Gamma (read-only)" v={POLYMARKET.gammaApi} />
          </dl>
        </Panel>
      </div>
    </>
  );
}
