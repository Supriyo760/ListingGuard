# ListingGuard Troubleshooting Guide

Common setup, payment, and Telegraph DevNode errors and how to resolve them.

---

## 1. Environment & Configuration Errors

### `You pasted a public wallet address (42 chars) into PRIVATE_KEY`
- **Cause:** `.env` has a public `0x...` address (42 characters) instead of a 64-character hex private key.
- **Fix:** Export the 64-character private key of a **throwaway Sepolia testnet wallet** and set `PRIVATE_KEY=0x...` in `.env`, OR remove `PRIVATE_KEY` and set `TELEGRAPH_API_KEY=anjoman_...` from [anjoman.ai/dashboard/api-keys](https://anjoman.ai/dashboard/api-keys).

### `Neither PRIVATE_KEY nor TELEGRAPH_API_KEY is configured`
- **Cause:** You selected Live mode in the Web UI or CLI without configuring credentials in `.env`.
- **Fix:** Either add `PRIVATE_KEY` / `TELEGRAPH_API_KEY` to `.env`, or switch the UI to **Dry-Run (Simulated)** / pass `--mock` in the CLI (`npm run memo -- <addr> --mock`).

---

## 2. Escrow Payment & 402 Errors

### `402 Insufficient escrow balance`
- **Cause:** Your Sepolia wallet or Anjoman account does not have enough deposited USDC in the Escrow Diamond (`0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b`).
- **Fix:**
  1. Get Sepolia ETH from a testnet faucet for gas.
  2. Run `npm run deposit` (auto-mints 5 test USDC if needed, approves Diamond, and deposits into escrow).
  3. Verify your available balance via `GET /api/health` or `https://devnode.telegraphprotocol.com/v1/ledger/account/<YOUR_ADDRESS>`.

### `402 charge limit reached`
- **Cause:** Too many escrow charges landed in the same block / window.
- **Fix:** ListingGuard automatically waits 4 seconds and retries once (`attempt < 2`). If running backtests against live nodes, keep pacing enabled.

### `402 nonce / expiry / could not be recorded`
- **Cause:** Reused `nonce`, clock skew pushing `validBefore - validAfter > 120s`, or `from` address not lowercase.
- **Fix:** Ensure your system clock is synced via NTP. `EscrowClient` automatically generates a fresh `crypto.randomUUID()` nonce and keeps the validity window at 105 seconds (`now - 5` to `now + 100`).

---

## 3. Telegraph Node & Miner Responses

### `400 Invalid parameters for intent ...`
- **Cause:** Malformed token contract address, invalid repository URL, or unsupported chain.
- **Fix:** Ensure `tokenAddress` is a valid 40-hex `0x...` EVM address and `chain` is one of `ethereum`, `polygon`, or `arbitrum`. Notice ListingGuard validates requests with `zod` locally first so you do not waste escrow on malformed bodies.

### `429 Rate limit exceeded`
- **Cause:** Telegraph enforces 60 new questions/minute per client (and 30 req/min on API keys). The local server also enforces a 5-second cooldown between live runs.
- **Fix:** Wait 5–10 seconds and retry.

### `200 OK` but Memo Verdict is `REVIEW` ("Required Evidence Missing")
- **Cause:** One or more miners returned `fulfillment.status: "partial"` or a required field with `field_status` equal to `"missing"`, `"rejected"`, or `"unavailable"`.
- **Why this happens:** By design (`AGENTS.md` / `SPEC.md`), ListingGuard **fails closed**. A `200` HTTP status is still billed, but unverified fields can **never** produce a `LIST` verdict. Expand the check row in the UI ledger to inspect exact per-field `field_status` tags and miner provenance.

### `503 No compatible miner` / Check shows `FAILED`
- **Cause:** No live miner answered an intent within `deadlineMs` (20s default). Failed `5xx` asks are **not billed** by Telegraph.
- **Fix:** Check miner counts on the **Miners & Policy** tab (`GET /api/health`) to see which intents currently have active miners on DevNode.
