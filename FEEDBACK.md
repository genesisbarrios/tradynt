# Uniswap API: developer feedback

Context: Tradynt's News Trader proposes an ETH→USDC swap on Ethereum Sepolia when the user's USDC collateral runs low. An AI agent proposes the swap, a deterministic risk engine checks it, and the user signs in their own wallet. The server stores the exact transactions when the proposal is made and shows them decoded on an approval page. Code: `packages/execution/src/evm/uniswap.ts`.

Status when written: the adapter is built and unit-tested against the documented request/response shapes. It has not yet been run against the live API, because the API key was still pending. A "Live run" section will be added after the first real Sepolia swap.

## What worked well

- **The no-Permit2 (proxy approval) flow fits agent-built transactions.** `x-permit2-disabled: true` returns a transaction we can store as-is before the user approves. In the Permit2 flow, the user's signature has to be folded into the calldata at signing time, so a stored proposal can't hold the final bytes and a reviewer can't see exactly what will be signed.
- **`x-agent-info`** is a good idea. We send `decision_origin: "human_mediated"`, which matches what actually happens.
- **Clear split between `/check_approval`, `/quote` and `/swap`.** Each step maps onto a stage of our pipeline (propose, risk check, approve).

## Friction

1. **Approvals default to unlimited.** `/check_approval` returns an approve for an effectively unlimited amount. For an agent product that's the wrong default. We rebuild the approve for the exact input amount and never forward the API's one. A documented `exact: true` option would help.
2. **Several Universal Router addresses on Sepolia.** The deployments page lists more than one router version on Sepolia. To check that `/swap` output targets a legitimate contract, we keep an allowlist of all three. A field in the `/swap` response naming the router version, or one canonical address per chain, would make this check simpler.
3. **No decoded view of the swap.** `/swap` returns raw calldata. To show the user what they are signing, we decode the proxy's `execute(router, token, amount, commands, inputs, deadline)` and map Universal Router command bytes to names ourselves. An optional decoded summary in the response (commands, amounts, recipient, deadline) would remove the need to ship our own command table, which goes stale when commands are added.
4. **Re-quoting at approval time.** Quotes expire quickly, but approval is a human step that can take minutes. We re-quote at approval and refuse if the new output falls below the risk-checked minimum. Guidance in the docs for human-in-the-loop flows (expected quote lifetime, recommended re-quote pattern) would help other agent builders.
5. **Testnet liquidity is unclear up front.** The docs say which testnets are supported, but not which pairs actually have routes there. A short list of known-routable Sepolia pairs would save a round of trial and error.

## Suggestions

- An `exact` approval option on `/check_approval`.
- A decoded summary (or a typed `routing` breakdown with the router address and version) alongside `/swap` calldata.
- A "building agents" page covering human approval, stored transactions and `x-agent-info` together.
