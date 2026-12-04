// Spike: real SaucerSwap V2 testnet swap, HBAR -> SAUCE.
//
// SPIKE ONLY: to prove the router call, path encoding and receipt check work, this script signs
// with the operator test account. In the product, the same unsigned bytes are signed in HashPack
// by the user, and the operator never signs trades.
//
// Usage: pnpm exec tsx --env-file=.env scripts/spike-saucerswap.ts [--execute]
import { AccountId, Client, PrivateKey, TokenAssociateTransaction, Transaction } from "@hiero-ledger/sdk";
import { HEDERA_TESTNET } from "@tradynt/shared";
import { buildHbarToTokenSwap, minOut, quoteExactInput, SAUCER_TESTNET, verifyHederaTx } from "@tradynt/execution";

const execute = process.argv.includes("--execute");
const SAUCE = HEDERA_TESTNET.tokens.SAUCE.id;
const amountIn = 100_000_000n; // 1 HBAR

const q = await quoteExactInput(SAUCER_TESTNET.whbarToken, SAUCE, 3000, amountIn);
console.log(`quote: 1 HBAR -> ${Number(q.amountOut) / 1e6} SAUCE (gas est ${q.gasEstimate})`);
const amountOutMinimum = minOut(q.amountOut, 50); // 0.5%

const operatorId = process.env.HEDERA_OPERATOR_ID!;
const key = PrivateKey.fromStringECDSA(process.env.HEDERA_OPERATOR_KEY!.replace(/^0x/, ""));
const client = Client.forTestnet().setOperator(operatorId, key);
const evm = `0x${key.publicKey.toEvmAddress()}`;

const unsigned = buildHbarToTokenSwap({
  client, payerAccountId: operatorId, recipientEvmAddress: evm, tokenOut: SAUCE, fee: 3000,
  amountInTinybar: amountIn, amountOutMinimum, deadlineSec: Math.floor(Date.now() / 1000) + 120,
});
console.log("unsigned tx:", unsigned.transactionId, `${unsigned.bytes.length} bytes`, unsigned.summary);

if (!execute) {
  console.log("dry run (pass --execute to sign with the operator test account and submit)");
  process.exit(0);
}

// The receiving account must be associated with SAUCE (HTS rule).
const bal = await (await fetch(`${HEDERA_TESTNET.mirrorNode}/api/v1/accounts/${operatorId}/tokens?token.id=${SAUCE}`)).json() as { tokens: unknown[] };
if (!bal.tokens.length) {
  const r = await (await new TokenAssociateTransaction().setAccountId(AccountId.fromString(operatorId)).setTokenIds([SAUCE]).execute(client)).getReceipt(client);
  console.log("associated SAUCE:", r.status.toString());
}

const tx = Transaction.fromBytes(unsigned.bytes);
const signed = await tx.sign(key);
const resp = await signed.execute(client);
const receipt = await resp.getReceipt(client);
console.log("receipt:", receipt.status.toString(), resp.transactionId.toString());

await new Promise((r) => setTimeout(r, 6000));
console.log("mirror verification:", await verifyHederaTx(resp.transactionId.toString()));
client.close();
