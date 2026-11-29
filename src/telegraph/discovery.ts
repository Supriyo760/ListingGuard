export interface IntentSummary {
  name?: string;
  intent_name?: string;
  intent_id?: string;
  miner_count?: number;
  lifecycle_state?: string;
  description?: string;
  category?: string;
  [key: string]: unknown;
}

export interface AccountLedger {
  address: string;
  available: string; // in micro USDC
  deposited?: string;
  charged?: string;
  locked?: string;
  active_root?: {
    epoch_id?: number;
    seq?: number;
  };
  [key: string]: unknown;
}

export interface SupportedIntentStatus {
  intent: string;
  minerCount: number;
  lifecycleState: string;
  required: boolean;
}

export interface HealthCheckResult {
  reachable: boolean;
  intentsCount: number;
  missingRequiredIntents: string[];
  supportedIntents: SupportedIntentStatus[];
  escrowAvailableMicroUsdc: number | null;
  escrowDepositedMicroUsdc: number | null;
  escrowChargedMicroUsdc: number | null;
  epochId: number | null;
  error?: string;
}

export const REQUIRED_INTENTS = [
  "SECURITY_REVIEW_GENERAL",
  "TOKEN_HOLDER_COUNT_GENERAL",
  "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL",
  "WASH_TRADING_DETECTION_GENERAL",
];

export const OPTIONAL_INTENTS = [
  "WALLET_BALANCE_CHECK_GENERAL",
  "SANCTIONS_SCREENING_MATCH_GENERAL",
  "SOCIAL_BOT_DETECTION_GENERAL",
  "CODE_REVIEW_GENERAL",
];

export async function getIntents(nodeUrl: string): Promise<IntentSummary[]> {
  const url = `${nodeUrl.replace(/\/+$/, "")}/engine/v1/intents`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch intents: ${res.statusText}`);
  }
  const data: any = await res.json();
  return Array.isArray(data) ? data : data.intents || [];
}

export async function getIntentSchema(
  nodeUrl: string,
  intentName: string
): Promise<Record<string, unknown>> {
  const url = `${nodeUrl.replace(/\/+$/, "")}/engine/v1/intents/${intentName}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch intent schema for ${intentName}: ${res.statusText}`);
  }
  return res.json() as Promise<Record<string, unknown>>;
}

export async function getMinersForIntent(
  nodeUrl: string,
  intentName: string
): Promise<any[]> {
  const url = `${nodeUrl.replace(/\/+$/, "")}/engine/v1/intents/${intentName}/miners`;
  const res = await fetch(url);
  if (!res.ok) {
    return [];
  }
  const data: any = await res.json();
  return Array.isArray(data) ? data : data.miners || [];
}

export async function getLeaderboard(nodeUrl: string): Promise<any[]> {
  const url = `${nodeUrl.replace(/\/+$/, "")}/leaderboard/miners`;
  const res = await fetch(url);
  if (!res.ok) {
    return [];
  }
  const data: any = await res.json();
  return Array.isArray(data) ? data : data.miners || [];
}

export async function getAccountLedger(
  nodeUrl: string,
  address: string
): Promise<AccountLedger | null> {
  const url = `${nodeUrl.replace(/\/+$/, "")}/v1/ledger/account/${address.toLowerCase()}`;
  const res = await fetch(url);
  if (!res.ok) {
    return null;
  }
  return res.json() as Promise<AccountLedger>;
}

export async function checkNodeHealth(
  nodeUrl: string,
  address?: string
): Promise<HealthCheckResult> {
  try {
    const intents = await getIntents(nodeUrl);
    const intentMap = new Map(
      intents.map((i) => [
        i.intent_name || i.intent_id || i.name || "",
        i,
      ])
    );

    const missingRequired: string[] = [];
    for (const req of REQUIRED_INTENTS) {
      const info = intentMap.get(req);
      const count = info?.miner_count ?? 0;
      if (count === 0) {
        missingRequired.push(req);
      }
    }

    const supportedIntents: SupportedIntentStatus[] = [
      ...REQUIRED_INTENTS.map((name) => {
        const info = intentMap.get(name);
        return {
          intent: name,
          minerCount: info?.miner_count ?? 0,
          lifecycleState: info?.lifecycle_state || "unknown",
          required: true,
        };
      }),
      ...OPTIONAL_INTENTS.map((name) => {
        const info = intentMap.get(name);
        return {
          intent: name,
          minerCount: info?.miner_count ?? 0,
          lifecycleState: info?.lifecycle_state || "unknown",
          required: false,
        };
      }),
    ];

    let escrowAvailable: number | null = null;
    let escrowDeposited: number | null = null;
    let escrowCharged: number | null = null;
    let epochId: number | null = null;

    if (address) {
      const ledger = await getAccountLedger(nodeUrl, address);
      if (ledger) {
        if (ledger.available) escrowAvailable = parseInt(ledger.available, 10);
        if (ledger.deposited) escrowDeposited = parseInt(ledger.deposited, 10);
        if (ledger.charged) escrowCharged = parseInt(ledger.charged, 10);
        if (ledger.active_root?.epoch_id !== undefined) {
          epochId = ledger.active_root.epoch_id;
        }
      }
    }

    return {
      reachable: true,
      intentsCount: intents.length,
      missingRequiredIntents: missingRequired,
      supportedIntents,
      escrowAvailableMicroUsdc: escrowAvailable,
      escrowDepositedMicroUsdc: escrowDeposited,
      escrowChargedMicroUsdc: escrowCharged,
      epochId,
    };
  } catch (err: any) {
    return {
      reachable: false,
      intentsCount: 0,
      missingRequiredIntents: REQUIRED_INTENTS,
      supportedIntents: [],
      escrowAvailableMicroUsdc: null,
      escrowDepositedMicroUsdc: null,
      escrowChargedMicroUsdc: null,
      epochId: null,
      error: err.message,
    };
  }
}
