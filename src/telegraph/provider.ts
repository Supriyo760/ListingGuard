import { parseSafeNodeResponse, type NodeAskResponse } from "./types.js";
import {
  EscrowClient,
  InsufficientEscrowError,
  InvalidParamsError,
  type AskOptions,
  type EscrowAskResult,
} from "./escrow.js";
import { getAccountLedger, getMinersForIntent } from "./discovery.js";

export interface ITelegraphProvider {
  ask(options: AskOptions): Promise<EscrowAskResult>;
  directAsk(minerId: string, options: AskOptions): Promise<EscrowAskResult>;
  getBalance(address: string): Promise<number>; // in micro USDC
  getTopMiners(intent: string, count?: number): Promise<string[]>;
}

async function fetchTopMinerIds(nodeUrl: string, intent: string, count = 2): Promise<string[]> {
  try {
    const miners = await getMinersForIntent(nodeUrl, intent);
    if (!miners || miners.length === 0) return [];
    return miners
      .slice(0, count)
      .map((m: any) => m.miner_id || m.id || m.slug || String(m))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export class LiveTelegraphProvider implements ITelegraphProvider {
  private escrowClient: EscrowClient;
  private nodeUrl: string;

  constructor(nodeUrl: string, privateKey: `0x${string}`) {
    this.nodeUrl = nodeUrl;
    this.escrowClient = new EscrowClient({ nodeUrl, privateKey });
  }

  public get address(): `0x${string}` {
    return this.escrowClient.address;
  }

  public async ask(options: AskOptions): Promise<EscrowAskResult> {
    return this.escrowClient.ask(options);
  }

  public async directAsk(minerId: string, options: AskOptions): Promise<EscrowAskResult> {
    return this.escrowClient.ask({ ...options, minerId });
  }

  public async getBalance(address: string): Promise<number> {
    const ledger = await getAccountLedger(this.nodeUrl, address);
    if (!ledger || !ledger.available) return 0;
    return parseInt(ledger.available, 10);
  }

  public async getTopMiners(intent: string, count = 2): Promise<string[]> {
    return fetchTopMinerIds(this.nodeUrl, intent, count);
  }
}

/**
 * Normalizes a response from Anjoman's `/engine/ask` or `/engine/ask/:minerId`
 * (which wraps the node response inside `{ result, receipt }`) into `EscrowAskResult`.
 */
export function parseApiKeyAskPayload(rawJson: unknown, status = 200): EscrowAskResult {
  if (rawJson && typeof rawJson === "object" && !Array.isArray(rawJson)) {
    const obj = rawJson as Record<string, unknown>;
    const inner = obj.result;
    const isWrappedNodeReply =
      "receipt" in obj ||
      (inner !== null &&
        typeof inner === "object" &&
        !Array.isArray(inner) &&
        ("field_status" in inner || "miner_id" in inner || "signal_hash" in inner || "result" in inner));

    if (isWrappedNodeReply) {
      return {
        status,
        data: parseSafeNodeResponse(inner),
        receipt: (obj.receipt as EscrowAskResult["receipt"]) ?? null,
      };
    }
  }

  return {
    status,
    data: parseSafeNodeResponse(rawJson),
    receipt: null,
  };
}

/**
 * Provider authenticated via an Anjoman API Key (`Authorization: Bearer ...`)
 * against `https://backend.telegraphprotocol.com`, removing the need for a local
 * Sepolia wallet or per-call EIP-191 signing.
 */
export class ApiKeyTelegraphProvider implements ITelegraphProvider {
  private backendUrl: string;
  private nodeUrl: string;
  private apiKey: string;

  constructor(
    apiKey: string,
    nodeUrl = "https://devnode.telegraphprotocol.com",
    backendUrl = "https://backend.telegraphprotocol.com"
  ) {
    this.apiKey = apiKey;
    this.nodeUrl = nodeUrl.replace(/\/+$/, "");
    this.backendUrl = backendUrl.replace(/\/+$/, "");
  }

  public async ask(options: AskOptions, attempt = 1): Promise<EscrowAskResult> {
    const endpoint = options.minerId
      ? `${this.backendUrl}/engine/ask/${options.minerId}`
      : `${this.backendUrl}/engine/ask`;

    const bodyObj: Record<string, unknown> = {};
    if (options.intent) bodyObj.intent = options.intent;
    if (options.params) bodyObj.params = options.params;
    if (options.query) bodyObj.query = options.query;
    // Direct miner calls do not accept a budget parameter per Anjoman API docs
    if (!options.minerId && options.maxBudgetMicro !== undefined) {
      bodyObj.max_budget_usdc = options.maxBudgetMicro;
    }
    if (options.deadlineMs !== undefined) {
      bodyObj.deadline_ms = options.deadlineMs;
    }

    const timeoutMs = (options.deadlineMs ?? 20000) + 15000;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(bodyObj),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 401 || res.status === 403) {
      const errBody: any = await res.json().catch(() => ({}));
      throw new Error(
        `Anjoman API key rejected (${res.status}): ${errBody.message || errBody.error || "Check TELEGRAPH_API_KEY"}`
      );
    }

    if (res.status === 400 || res.status === 402) {
      const errBody: any = await res.json().catch(() => ({}));
      const msg = String(errBody.message || errBody.reason || errBody.error || "");
      const lower = msg.toLowerCase();
      if (lower.includes("balance") || lower.includes("insufficient") || lower.includes("empty") || res.status === 402) {
        throw new InsufficientEscrowError(
          `Insufficient Anjoman escrow balance: ${msg || "Fund your account at https://anjoman.ai"}`
        );
      }
      if (res.status === 400) {
        throw new InvalidParamsError(
          `Invalid parameters for intent ${options.intent}: ${msg || JSON.stringify(errBody)}`,
          errBody
        );
      }
    }

    if (res.status === 429) {
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 5000));
        return this.ask(options, attempt + 1);
      }
      throw new Error("Anjoman API rate limit exceeded (429)");
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Anjoman API error (${res.status}): ${errText}`);
    }

    const rawJson = await res.json();
    return parseApiKeyAskPayload(rawJson, res.status);
  }

  public async directAsk(minerId: string, options: AskOptions): Promise<EscrowAskResult> {
    return this.ask({ ...options, minerId });
  }

  public async getEscrowSummary(): Promise<{
    availableMicroUsdc: number | null;
    depositedMicroUsdc: number | null;
    unbilledMicroUsdc: number | null;
  }> {
    try {
      const res = await fetch(`${this.backendUrl}/engine/escrow/balance`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { availableMicroUsdc: null, depositedMicroUsdc: null, unbilledMicroUsdc: null };
      }
      const data: any = await res.json();
      const toMicro = (v: unknown) => {
        if (v === null || v === undefined || v === "") return null;
        const n = parseFloat(String(v));
        return Number.isFinite(n) ? Math.round(n * 1_000_000) : null;
      };
      return {
        availableMicroUsdc: toMicro(data.effectiveBalance),
        depositedMicroUsdc: toMicro(data.escrowBalance),
        unbilledMicroUsdc: toMicro(data.unbilled),
      };
    } catch {
      return { availableMicroUsdc: null, depositedMicroUsdc: null, unbilledMicroUsdc: null };
    }
  }

  public async getBalance(_address: string): Promise<number> {
    const summary = await this.getEscrowSummary();
    return summary.availableMicroUsdc ?? 0;
  }

  public async getTopMiners(intent: string, count = 2): Promise<string[]> {
    return fetchTopMinerIds(this.nodeUrl, intent, count);
  }
}

export type AuthMode = "escrow" | "apikey" | "mock";

/**
 * Selects the appropriate Telegraph intelligence provider (`escrow`, `apikey`, or `mock`).
 */
export function resolveTelegraphProvider(params: {
  nodeUrl: string;
  backendUrl?: string;
  privateKey?: string;
  apiKey?: string;
  mock?: boolean;
  preferredAuth?: "escrow" | "apikey";
}): { provider: ITelegraphProvider; mode: AuthMode } {
  if (params.mock) {
    return { provider: new MockTelegraphProvider(), mode: "mock" };
  }
  if (params.preferredAuth === "apikey") {
    if (!params.apiKey) {
      throw new Error("TELEGRAPH_API_KEY is not configured; cannot use API Key mode.");
    }
    return {
      provider: new ApiKeyTelegraphProvider(params.apiKey, params.nodeUrl, params.backendUrl),
      mode: "apikey",
    };
  }
  if (params.preferredAuth === "escrow") {
    if (!params.privateKey) {
      throw new Error("PRIVATE_KEY is not configured; cannot use Sepolia Escrow mode.");
    }
    return {
      provider: new LiveTelegraphProvider(params.nodeUrl, params.privateKey as `0x${string}`),
      mode: "escrow",
    };
  }
  if (params.privateKey) {
    return {
      provider: new LiveTelegraphProvider(params.nodeUrl, params.privateKey as `0x${string}`),
      mode: "escrow",
    };
  }
  if (params.apiKey) {
    return {
      provider: new ApiKeyTelegraphProvider(params.apiKey, params.nodeUrl, params.backendUrl),
      mode: "apikey",
    };
  }
  throw new Error(
    "Neither PRIVATE_KEY nor TELEGRAPH_API_KEY is configured. Set one in .env or use mock mode."
  );
}

export interface MockScenario {
  intent: string;
  response: NodeAskResponse;
  status?: number;
  delayMs?: number;
  shouldFail?: boolean;
  failureError?: string;
  receipt?: any;
}

export class MockTelegraphProvider implements ITelegraphProvider {
  private scenarios: Map<string, MockScenario> = new Map();
  private defaultBalanceMicro = 5000000; // 5 USDC
  public callHistory: AskOptions[] = [];

  constructor(scenarios?: MockScenario[]) {
    if (scenarios) {
      for (const s of scenarios) {
        this.scenarios.set(s.intent, s);
      }
    }
  }

  public setScenario(intent: string, scenario: MockScenario) {
    this.scenarios.set(intent, scenario);
  }

  public setBalance(microUsdc: number) {
    this.defaultBalanceMicro = microUsdc;
  }

  public async ask(options: AskOptions): Promise<EscrowAskResult> {
    this.callHistory.push(options);
    const scenario = this.scenarios.get(options.intent);

    if (scenario?.delayMs) {
      await new Promise((r) => setTimeout(r, scenario.delayMs));
    }

    if (scenario?.shouldFail) {
      throw new Error(scenario.failureError || `Simulated failure for ${options.intent}`);
    }

    if (scenario) {
      return {
        status: scenario.status || 200,
        data: scenario.response,
        receipt: scenario.receipt || {
          receipt_hash: `0xmockreceipt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          epoch_id: "123456",
          amount: 10000,
        },
      };
    }

    // Default mock response per intent
    const defaultData = this.generateDefaultMockResponse(options);
    return {
      status: 200,
      data: defaultData,
      receipt: {
        receipt_hash: `0xmockreceipt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        epoch_id: "123456",
        amount: 10000,
      },
    };
  }

  public async directAsk(minerId: string, options: AskOptions): Promise<EscrowAskResult> {
    return this.ask({ ...options, minerId });
  }

  public async getBalance(_address: string): Promise<number> {
    return this.defaultBalanceMicro;
  }

  public async getTopMiners(_intent: string, count = 2): Promise<string[]> {
    return Array.from({ length: count }, (_, i) => `mock_miner_${i + 1}`);
  }

  private generateDefaultMockResponse(options: AskOptions): NodeAskResponse {
    const intent = options.intent;
    const base = {
      miner_id: options.minerId || "mock_miner_alpha",
      miner_name: "Mock Intelligence Provider",
      result_shape: "intent" as const,
      cost_usd: 0.01,
      duration_ms: 120,
      intent,
      signal_hash: `0xmocksignal_${Date.now()}`,
      fulfillment: {
        status: "complete" as const,
        payments: [
          {
            miner: options.minerId || "mock_miner_alpha",
            intent,
            amount_uusdc: 10000,
            receipt_hash: `0xmockreceipt_${Date.now()}`,
          },
        ],
      },
    };

    switch (intent) {
      case "SECURITY_REVIEW_GENERAL":
        return {
          ...base,
          field_status: {
            verdict: "ok",
            vulnerability_count: "ok",
            issues: "ok",
            summary: "ok",
          },
          result: {
            verdict: "pass",
            vulnerability_count: 0,
            issues: [],
            summary: "No critical or high vulnerabilities detected in contract audit.",
          },
        };

      case "TOKEN_HOLDER_COUNT_GENERAL":
        return {
          ...base,
          field_status: {
            holders_count: "ok",
            token_symbol: "ok",
            token: "ok",
            chain: "ok",
          },
          result: {
            token: options.params?.token,
            chain: options.params?.chain || "ethereum",
            holders_count: 1420,
            token_symbol: "GUARD",
          },
        };

      case "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL":
        return {
          ...base,
          field_status: {
            total_supply: "ok",
          },
          result: {
            total_supply: "1000000000",
          },
        };

      case "WALLET_BALANCE_CHECK_GENERAL":
        return {
          ...base,
          field_status: {
            balance: "ok",
            token_symbol: "ok",
            address: "ok",
            as_of: "ok",
          },
          result: {
            address: options.params?.address,
            chain: options.params?.chain,
            balance: "50000000", // 5% of 1B supply
            token_symbol: "GUARD",
            as_of: new Date().toISOString(),
          },
        };

      case "SANCTIONS_SCREENING_MATCH_GENERAL":
        return {
          ...base,
          field_status: {
            name: "ok",
            matched: "ok",
            matches: "ok",
            lists: "ok",
            match_score: "ok",
          },
          result: {
            name: options.params?.name,
            matched: false,
            matches: [],
            lists: ["OFAC", "EU", "UN"],
            match_score: 0.05,
          },
        };

      case "SOCIAL_BOT_DETECTION_GENERAL":
        return {
          ...base,
          field_status: {
            account: "ok",
            verdict: "ok",
            bot_score: "ok",
            signals: "ok",
          },
          result: {
            account: options.params?.account,
            verdict: "human",
            bot_score: 0.12,
            signals: ["organic_follower_growth", "high_interaction_diversity"],
          },
        };

      case "WASH_TRADING_DETECTION_GENERAL":
        return {
          ...base,
          field_status: {
            subject: "ok",
            verdict: "ok",
            wash_volume_pct: "ok",
            signals: "ok",
            summary: "ok",
          },
          result: {
            subject: options.params?.subject,
            verdict: "clean",
            wash_volume_pct: 4.2,
            signals: ["normal_order_decay", "no_circular_matching"],
            summary: "Trading volume matches natural market maker behavior.",
          },
        };

      case "CODE_REVIEW_GENERAL":
        return {
          ...base,
          field_status: {
            code: "ok",
            verdict: "ok",
            findings: "ok",
            summary: "ok",
          },
          result: {
            code: options.params?.code,
            verdict: "Approve",
            findings: [],
            summary: "Clean codebase structure, comprehensive test suite.",
          },
        };

      default:
        return {
          ...base,
          field_status: {},
          result: { raw: "ok" },
        };
    }
  }
}
