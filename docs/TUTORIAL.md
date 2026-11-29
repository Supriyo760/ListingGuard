# Tutorial: Buy Verified Token-Risk Intelligence from Telegraph in ~20 Lines

This walkthrough shows developers who have never used Telegraph how to pay for ranked machine intelligence using either:
1. **Option A — Anjoman API Key** (no wallet, no gas, zero signing overhead), or
2. **Option B — Direct Sepolia Escrow (`X-PAYMENT`)** (autonomous machine-to-machine EIP-191 authorization).

For full protocol docs, see [anjoman.ai/docs](https://anjoman.ai/docs) and [telegraphprotocol/bounties](https://github.com/telegraphprotocol/bounties).

---

## Option A: Anjoman API Key (Fastest — ~15 lines)

1. Sign in at [anjoman.ai](https://anjoman.ai) and fund your testnet escrow balance using [anjoman.ai/dashboard/faucet](https://anjoman.ai/dashboard/faucet).
2. Create an API key at [anjoman.ai/dashboard/api-keys](https://anjoman.ai/dashboard/api-keys) (starts with `anjoman_`).
3. Call `POST https://backend.telegraphprotocol.com/engine/ask`:

```ts
const res = await fetch("https://backend.telegraphprotocol.com/engine/ask", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.TELEGRAPH_API_KEY}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    intent: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL",
    params: { token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 on ethereum" },
    max_budget_usdc: 30000, // $0.03 max budget in micro-USDC
  }),
});

const { result, receipt } = await res.json();
if (result.field_status?.total_supply === "ok") {
  console.log("Verified Supply:", result.result.total_supply);
  console.log("Miner:", result.miner_name, "| Signal:", result.signal_hash);
  console.log("Escrow Receipt:", receipt?.receipt_hash);
}
```

---

## Option B: Direct Machine-to-Machine Escrow (`X-PAYMENT` — ~25 lines)

When your autonomous agent holds its own Sepolia wallet and has deposited test USDC into the Telegraph Escrow Diamond (`npm run deposit`):

```ts
import crypto from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`);
const url = "https://devnode.telegraphprotocol.com/engine/v1/ask";
const body = JSON.stringify({
  intent: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL",
  params: { token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 on ethereum" },
  max_budget_usdc: 30000,
});

// 1. Request 402 payment challenge (free)
const challengeRes = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
const challenge = await challengeRes.json();
const escrow = challenge.accepts.find((a: any) => a.scheme === "escrow");

// 2. Fill challenge template verbatim and sign with EIP-191
const now = Math.floor(Date.now() / 1000);
const auth = {
  from: account.address.toLowerCase(),
  to: escrow.payTo,
  value: escrow.extra.message.match(/Amount:\s*(\d+)\s*uUSDC/i)![1],
  validAfter: String(now - 5),
  validBefore: String(now + 100), // Keep window < 120s
  nonce: crypto.randomUUID(),
};
const message = escrow.extra.message
  .replaceAll("{from}", auth.from)
  .replaceAll("{nonce}", auth.nonce)
  .replaceAll("{validAfter}", auth.validAfter)
  .replaceAll("{validBefore}", auth.validBefore);
const signature = await account.signMessage({ message });

// 3. Re-POST the exact same body with X-PAYMENT header
const payment = Buffer.from(JSON.stringify({ x402Version: 2, scheme: "escrow", network: escrow.network, payload: { signature, authorization: auth } })).toString("base64");
const paidRes = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-PAYMENT": payment }, body });
const data = await paidRes.json();
console.log(data.miner_name, data.field_status, data.result, data.signal_hash);
```

### Critical Rules When Implementing Escrow Manually
1. **Header name:** `X-PAYMENT` (base64-encoded JSON), not `PAYMENT-SIGNATURE`.
2. **Lowercase `from`:** Always lowercase the payer EVM address inside `authorization.from` and `{from}`.
3. **Verbatim template:** Never construct your own message text — replace placeholders in `escrow.extra.message` directly and read `Amount:` from it.
4. **Identical body:** The paid POST body must match the 402 challenge POST body byte-for-byte.
5. **Fail closed on `field_status`:** An HTTP `200` can still carry `field_status.verdict = "missing"` or `"rejected"`. Treat any field `!== "ok"` as unverified!
