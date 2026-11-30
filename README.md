# ListingGuard 🛡️

> **Autonomous Token-Listing Risk Desk powered by Telegraph Machine Intelligence**  
> *Telegraph Hackathon Season II — Apps & Agents Track (Mission 01: Exchange)*

[![CI](https://github.com/Supriyo760/ListingGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/Supriyo760/ListingGuard/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-32%20passed-brightgreen.svg)]()
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue.svg)]()
[![Payments](https://img.shields.io/badge/Payments-Sepolia%20Escrow%20%26%20API%20Key-purple.svg)]()
[![Data](https://img.shields.io/badge/Data-Ethereum%20Mainnet-darkblue.svg)]()
[![MCP](https://img.shields.io/badge/Protocol-Model%20Context%20Protocol%20(MCP)-orange.svg)]()
[![Live Demo](https://img.shields.io/badge/Live%20App-Render-success.svg)](https://listingguard-wc6e.onrender.com/)

> 🌐 **Live Deployed App:** **[https://listingguard-wc6e.onrender.com/](https://listingguard-wc6e.onrender.com/)** *(Sepolia Escrow & Offline Mock Mode enabled)*  
> 📹 **Demo Video:** A full walkthrough showing live token intake, real-time SSE receipt streaming, fail-closed reconciliation, and Model Context Protocol (MCP) queries is packaged in [`final_video/listingguard_showcase.mp4`](final_video/listingguard_showcase.mp4).


https://github.com/user-attachments/assets/2845275d-4839-47a3-b79a-9b30a3b6c695


---

## 1. Problem & Context
Crypto exchanges review dozens of new token applications weekly. Listing reviews currently require manual analyst workflows taking **days to weeks**, juggling disjoint vendors (audit tools, blockchain explorers, sanctions screening lists, social analytics). In-house models are expensive and billed per-seat. Crucially, traditional diligence leaves **no verifiable cryptographic audit trail** of who attested to what or how much it cost.

**ListingGuard** transforms listing reviews into an autonomous, machine-to-machine desk. An applicant enters a token contract address along with disclosed insider wallets, core team names, social handle, and code repository. An autonomous desk purchases parallel, independent diligence checks from competing, ranked Telegraph miners (via direct Sepolia micro-escrow or Anjoman API Key). It reconciles the findings and outputs a **cryptographically signed Listing Risk Memo** stamped with a clear decision (**LIST**, **REVIEW**, or **REJECT**), cryptographic receipts, and an exact **cost line** at the bottom.

### With vs. Without Telegraph (Observed Comparison)

| Dimension | Without Telegraph (Manual / Single-LLM) | With Telegraph (`ListingGuard`) |
|---|---|---|
| **Turnaround Time** | ~14–21 days manual analyst review | **~2.6s cumulative miner time** (`429ms`–`1342ms` per check in live run) |
| **Cost Model** | ~$2,500–$5,000 vendor/audit retainers or per-seat SaaS | **$0.0400** observed across 4 live paid calls (`$0.01`/call on Sepolia testnet) |
| **Data Freshness** | Unranked single LLM guesses or stale CSV exports | Ranked specialist miners (`PREFLIGHT`, `DexScreener Search`, `TxLens`) |
| **Failure Visibility** | Hallucinated or silent gaps presented as confidence | **Fail-closed `field_status`**: partial answers marked `unverified` -> forced `REVIEW` |
| **Auditability** | Screenshots / PDFs with no provenance | Per-check `signal_hash`, `receipt_hash`, and EIP-191 signed canonical memo |

> **Real Live Run Example (`memo_1795299877993_e6a17563` — Circle `USDC`):**  
> `PREFLIGHT Infrastructure Signals` (#20260828) returned `total_supply = 44,366,008,678.1369` (`ok`) and `holders_count = 9,619,406` (`ok`) for `$0.01` each. However, `DexScreener Search` (#80002) and `TxLens` (#9002) returned `partial` fulfillments with `wash_volume_pct: missing` and `vulnerability_count: missing`. ListingGuard **refused to rubber-stamp `LIST`**, flagged both missing required checks, and sealed a verifiable **`REVIEW`** memo for **$0.0400 total**.

---

## 2. Architecture

```mermaid
flowchart TD
    User([Exchange Desk / Applicant]) -->|Token Application + Wallets| Server[Hono Server & SSE]
    Server --> Desk[Autonomous Diligence Desk]

    subgraph Telegraph Intelligence Network
        Desk -->|EIP-191 Escrow Auth| Node[Telegraph DevNode /engine/v1/ask]
        Node --> M1[SECURITY_REVIEW_GENERAL]
        Node --> M2[TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL]
        Node --> M3[TOKEN_HOLDER_COUNT_GENERAL]
        Node --> M4[WALLET_BALANCE_CHECK_GENERAL]
        Node --> M5[SANCTIONS_SCREENING_MATCH_GENERAL]
        Node --> M6[WASH_TRADING_DETECTION_GENERAL]
        Node --> M7[SOCIAL_BOT_DETECTION_GENERAL]
        Node --> M8[CODE_REVIEW_GENERAL]
    end

    M1 & M2 & M3 & M4 & M5 & M6 & M7 & M8 --> Reconcile[Reconciliation Engine & Cross-Check]
    Reconcile --> VerdictEngine[Verdict Engine / config/verdict.config.json]
    VerdictEngine --> MemoSigner[Canonical JSON & EIP-191 Signer]
    MemoSigner --> Output[Signed Listing Risk Memo + Cost Line]
```

---

## 3. Supported Checks & Telegraph Intents

| Check ID | Telegraph Intent | Target Entity | Required? |
|---|---|---|---|
| `security` | `SECURITY_REVIEW_GENERAL` | Smart contract bytecode / address | **Yes** |
| `supply` | `TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL` | Total token supply on chain | **Yes** |
| `holderCount` | `TOKEN_HOLDER_COUNT_GENERAL` | Unique token holder breadth | **Yes** |
| `wash` | `WASH_TRADING_DETECTION_GENERAL` | Volume authenticity & wash trade % | **Yes** |
| `walletBalance` | `WALLET_BALANCE_CHECK_GENERAL` | Disclosed insider/team wallets | If wallets given |
| `sanctions` | `SANCTIONS_SCREENING_MATCH_GENERAL` | Core team / signer legal names | If names given |
| `social` | `SOCIAL_BOT_DETECTION_GENERAL` | Project Twitter/X handle | If handle given |
| `codeReview` | `CODE_REVIEW_GENERAL` | GitHub repository codebase | If repo given |

---

## 4. Prerequisites & Setup

### Requirements
- **Node.js >= 20.0.0** (`node --version`)
- **Either:**
  - **Option A — Sepolia Escrow Wallet:** Throwaway Sepolia wallet with Sepolia ETH (gas) and test USDC ([faucet](https://anjoman.ai/dashboard/faucet)), **OR**
  - **Option B — Anjoman API Key:** Zero-wallet key from [anjoman.ai/dashboard/api-keys](https://anjoman.ai/dashboard/api-keys) (`TELEGRAPH_API_KEY=anjoman_...`)
- Star the official bounties repo: [github.com/telegraphprotocol/bounties](https://github.com/telegraphprotocol/bounties)

### Quick Start
```bash
# 1. Clone & install dependencies
git clone https://github.com/Supriyo760/ListingGuard.git
cd ListingGuard
npm install

# 2. Configure environment (.env)
cp .env.example .env
# Set either PRIVATE_KEY=0x... (Sepolia Escrow) OR TELEGRAPH_API_KEY=anjoman_... (API Key mode)

# 3. Fund Escrow (only needed for Option A / PRIVATE_KEY)
npm run deposit

# 4. Start local server & interactive Web UI
npm run dev
# Visit http://localhost:8787 in your browser
```

### Interactive Web UI Features
- **1-Click Token Presets:** Instantly load real historical tokens for testing (Circle USDC, Uniswap UNI, AnubisDAO $60M rug pull).
- **Direct Memo Deep-Linking:** Share or inspect completed compliance reports directly via URL query parameter (e.g. `http://localhost:8787?memo=<memoId>`).
- **Live Escrow & Benchmark Display:** Shows real-time spend and latency against traditional multi-week vendor audits (live run: `$0.0400` across 4 calls, `2.6s` cumulative miner latency).
- **Expandable Miner Receipts:** Inspect miner identity, millisecond duration, and direct links to on-chain Telegraph signal hashes & block delivery receipts.
- **Export & Compliance:** 1-click Download Signed Memo (`.json`), Print/Save Compliance Report (`PDF`), and live tamper detection test.

### MCP Server Integration (Claude Desktop / Cursor / VS Code / Claude Code)
ListingGuard exposes a zero-dependency **Model Context Protocol (MCP)** stdio server (`npm run mcp`) with `listingguard_audit_token`, `listingguard_verify_memo`, and `listingguard_network_health`:

```json
{
  "mcpServers": {
    "listingguard": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/ListingGuard/src/mcp.ts"],
      "env": {
        "TELEGRAPH_API_KEY": "anjoman_your_key_here"
      }
    }
  }
}
```

### Additional Guides
- **Developer Walkthrough:** [docs/TUTORIAL.md](docs/TUTORIAL.md) (*Buy Verified Token-Risk Intelligence in ~20 Lines*)
- **Troubleshooting:** [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) (*402 reasons, balance checks, fail-closed `field_status`*)

---

## 5. CLI Usage & Commands

### Generate a Listing Memo via CLI
```bash
# Run against Circle USDC on Ethereum mainnet
npm run memo -- 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 --symbol=USDC --social=circle

# Run with insider wallets, team names, and dual-miner crosscheck
npm run memo -- 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984 \
  --symbol=UNI \
  --names="Hayden Adams" \
  --social=Uniswap \
  --repo=https://github.com/Uniswap/v3-core \
  --crosscheck

# Offline / Demo Mode (uses deterministic MockProvider without consuming testnet funds)
npm run memo -- 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 --mock
```

### Verify Memo Cryptographic Authenticity
```bash
npm run verify -- data/memos/memo_example.json
```
This recomputes the canonical JSON `keccak256` content hash and audits the EIP-191 personal_sign signature against the signer's on-chain public address.

### Run Historical Backtest
```bash
# Evaluates verified mainnet tokens (good tokens vs documented rug pulls)
npm run backtest -- --mock
```
Writes a full report to `backtest-report.md`.

### Run Test Suite
```bash
npm test
```

---

## 6. How Verification Works

Every Listing Risk Memo is verifiable independently without trusting ListingGuard:
1. **Signal Inspection:** Each check returns a `signal_hash`. The raw miner inputs and outputs can be inspected directly on Telegraph:
   ```http
   GET https://devnode.telegraphprotocol.com/engine/v1/signal/{signalHash}
   ```
2. **Escrow Delivery Proofs:** Payment receipts returned via `X-PAYMENT-RESPONSE` and multi-miner fulfillments can be audited on-chain:
   ```http
   GET https://devnode.telegraphprotocol.com/v1/blocks/{epochId}/deliveries/{receiptHash}
   ```
3. **Memo Integrity:**
   ```bash
   npm run verify -- <memo.json>
   ```

---

## 7. Limitations & Honest Disclosures
- **Testnet Micropayments, Mainnet Data:** All intelligence queries inspect real production chains (Ethereum, Polygon, Arbitrum), while payment settlements execute on Ethereum Sepolia testnet escrow.
- **Disclosed Wallets Only:** Insider concentration is calculated strictly from the wallets disclosed by the applicant ($Total Disclosed \div Total Supply$), not exhaustive global graph deanonymization.
- **Judgment-Class Miners:** Intelligence is generated by competitive ranked machine learning models and heuristics, not formal verification proofs.
- **Public Telegraph Feed:** Queries submitted to Telegraph appear on the network's public daemon feed; confidential or non-public material should not be queried.
