import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { loadEnv, loadVerdictConfig } from "./config.js";
import { resolveTelegraphProvider } from "./telegraph/provider.js";
import { checkNodeHealth } from "./telegraph/discovery.js";
import { ApiKeyTelegraphProvider } from "./telegraph/provider.js";
import { ApplicationSchema, RunOptionsSchema, type Memo } from "./telegraph/types.js";
import { Desk } from "./engine/desk.js";
import { evaluateVerdict } from "./engine/verdict.js";
import {
  createAndSignMemo,
  renderMemoText,
  saveMemoToFile,
  verifyMemo,
} from "./engine/memo.js";

const MCP_PROTOCOL_VERSION = "2024-11-05";

const AuditToolArgsSchema = ApplicationSchema.extend({
  budgetUsd: RunOptionsSchema.shape.budgetUsd.optional(),
  crosscheck: RunOptionsSchema.shape.crosscheck.optional(),
  perAskBudgetMicro: RunOptionsSchema.shape.perAskBudgetMicro.optional(),
  deadlineMs: RunOptionsSchema.shape.deadlineMs.optional(),
  mock: z.boolean().optional(),
  authMode: z.enum(["escrow", "apikey"]).optional(),
});

const VerifyToolArgsSchema = z
  .object({
    memoPath: z.string().min(1).optional(),
    memo: z.record(z.unknown()).optional(),
  })
  .refine((v) => Boolean(v.memoPath || v.memo), {
    message: "Provide either 'memoPath' or 'memo'.",
  });

export const MCP_TOOLS = [
  {
    name: "listingguard_audit_token",
    description:
      "Run ListingGuard's parallel token-listing diligence desk via Telegraph (smart contract security, holder count, total supply, wash trading, optional disclosed wallet balances, team sanctions, social bots, and code review). Returns a cryptographically signed LIST/REVIEW/REJECT Risk Memo with cost line and receipts.",
    inputSchema: {
      type: "object",
      properties: {
        tokenAddress: {
          type: "string",
          description: "Target 40-hex EVM contract address (0x...).",
        },
        chain: {
          type: "string",
          enum: ["ethereum", "polygon", "arbitrum"],
          default: "ethereum",
          description: "Mainnet chain where the token contract lives.",
        },
        tokenSymbol: { type: "string", description: "Optional token ticker symbol." },
        disclosedWallets: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              address: { type: "string" },
            },
            required: ["label", "address"],
          },
          description: "Disclosed team/treasury wallets for insider concentration calculation.",
        },
        teamNames: {
          type: "array",
          items: { type: "string" },
          description: "Core team or signer names for OFAC/sanctions screening.",
        },
        socialHandle: { type: "string", description: "Project X/Twitter handle." },
        repoUrl: { type: "string", description: "GitHub repository URL for code review." },
        budgetUsd: {
          type: "number",
          default: 1.0,
          description: "Maximum USD budget cap for this memo run.",
        },
        crosscheck: {
          type: "boolean",
          default: false,
          description: "Query top-2 miners directly on security and sanctions checks.",
        },
        mock: {
          type: "boolean",
          default: false,
          description: "Run offline simulated MockTelegraphProvider without spending escrow.",
        },
        authMode: {
          type: "string",
          enum: ["escrow", "apikey"],
          description: "Override live payment mode (Sepolia escrow wallet vs Anjoman API key).",
        },
      },
      required: ["tokenAddress"],
    },
  },
  {
    name: "listingguard_verify_memo",
    description:
      "Audit a saved ListingGuard Risk Memo JSON file or object by recomputing its canonical keccak256 contentHash and recovering the EIP-191 signer address.",
    inputSchema: {
      type: "object",
      properties: {
        memoPath: {
          type: "string",
          description: "Path to a saved memo JSON file (e.g. data/memos/memo_....json).",
        },
        memo: {
          type: "object",
          description: "Raw Memo JSON object to verify directly.",
        },
      },
    },
  },
  {
    name: "listingguard_network_health",
    description:
      "Inspect Telegraph DevNode reachability, live miner counts for ListingGuard's 8 required and optional intents, and current escrow balance.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function mcpSuccess(id: string | number | null | undefined, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function mcpError(id: string | number | null | undefined, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function runAuditTool(rawArgs: unknown) {
  const parsed = AuditToolArgsSchema.safeParse(rawArgs || {});
  if (!parsed.success) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Invalid arguments: ${parsed.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")}`,
        },
      ],
    };
  }

  const env = loadEnv();
  const verdictConfig = loadVerdictConfig();
  const data = parsed.data;

  const useMock = Boolean(data.mock);
  const { provider, mode } = resolveTelegraphProvider({
    nodeUrl: env.TELEGRAPH_NODE,
    backendUrl: env.TELEGRAPH_BACKEND,
    privateKey: env.PRIVATE_KEY,
    apiKey: env.TELEGRAPH_API_KEY,
    mock: useMock,
    preferredAuth: data.authMode,
  });

  const application = {
    chain: data.chain,
    tokenAddress: data.tokenAddress,
    tokenSymbol: data.tokenSymbol,
    disclosedWallets: data.disclosedWallets,
    teamNames: data.teamNames,
    socialHandle: data.socialHandle,
    repoUrl: data.repoUrl,
  };

  const desk = new Desk(provider);
  const runResult = await desk.run(application, {
    budgetUsd: data.budgetUsd ?? verdictConfig.defaults.memoBudgetUsd,
    crosscheck: data.crosscheck ?? false,
    perAskBudgetMicro: data.perAskBudgetMicro ?? verdictConfig.defaults.perAskBudgetMicro,
    deadlineMs: data.deadlineMs ?? verdictConfig.defaults.deadlineMs,
  });

  const verdictResult = evaluateVerdict(application, runResult.checks, verdictConfig);
  const signingKey =
    (env.PRIVATE_KEY as `0x${string}`) ||
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

  const memo = await createAndSignMemo({
    application,
    checks: runResult.checks,
    verdict: verdictResult.verdict,
    reasons: verdictResult.reasons,
    missingEvidence: verdictResult.missingEvidence,
    budgetUsd: runResult.budgetUsd,
    spentUsd: runResult.totalSpentUsd,
    skipped: runResult.skipped,
    durationMs: runResult.durationMs,
    privateKey: signingKey,
  });

  const savedPath = saveMemoToFile(memo);
  const durationSec = Number((runResult.durationMs / 1000).toFixed(1));
  const summaryText = renderMemoText(memo, durationSec);

  return {
    isError: false,
    content: [
      {
        type: "text",
        text: `${summaryText}\nProvider Mode: ${mode}\nSaved Memo: ${savedPath}`,
      },
      {
        type: "text",
        text: JSON.stringify(memo, null, 2),
      },
    ],
  };
}

async function runVerifyTool(rawArgs: unknown) {
  const parsed = VerifyToolArgsSchema.safeParse(rawArgs || {});
  if (!parsed.success) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: parsed.error.issues.map((i) => i.message).join("; "),
        },
      ],
    };
  }

  let memoObj: Memo;
  if (parsed.data.memoPath) {
    const resolved = path.resolve(process.cwd(), parsed.data.memoPath);
    if (!fs.existsSync(resolved)) {
      return {
        isError: true,
        content: [{ type: "text", text: `Memo file not found: ${resolved}` }],
      };
    }
    memoObj = JSON.parse(fs.readFileSync(resolved, "utf-8")) as Memo;
  } else {
    memoObj = parsed.data.memo as unknown as Memo;
  }

  const audit = await verifyMemo(memoObj);
  return {
    isError: !audit.valid,
    content: [
      {
        type: "text",
        text: JSON.stringify(audit, null, 2),
      },
    ],
  };
}

async function runHealthTool() {
  const env = loadEnv();
  const signerAddress = env.PRIVATE_KEY
    ? privateKeyToAccount(env.PRIVATE_KEY as `0x${string}`).address
    : undefined;

  const health = await checkNodeHealth(env.TELEGRAPH_NODE, signerAddress);
  let escrowAvailableMicroUsdc = health.escrowAvailableMicroUsdc;
  let escrowDepositedMicroUsdc = health.escrowDepositedMicroUsdc;

  if (escrowAvailableMicroUsdc === null && env.TELEGRAPH_API_KEY) {
    const apiClient = new ApiKeyTelegraphProvider(
      env.TELEGRAPH_API_KEY,
      env.TELEGRAPH_NODE,
      env.TELEGRAPH_BACKEND
    );
    const summary = await apiClient.getEscrowSummary();
    escrowAvailableMicroUsdc = summary.availableMicroUsdc;
    escrowDepositedMicroUsdc = summary.depositedMicroUsdc;
  }

  return {
    isError: false,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            node: env.TELEGRAPH_NODE,
            backend: env.TELEGRAPH_BACKEND,
            signerConfigured: Boolean(env.PRIVATE_KEY),
            apiKeyConfigured: Boolean(env.TELEGRAPH_API_KEY),
            signerAddress: signerAddress || null,
            ...health,
            escrowAvailableMicroUsdc,
            escrowDepositedMicroUsdc,
          },
          null,
          2
        ),
      },
    ],
  };
}

/**
 * Handles a single JSON-RPC 2.0 MCP message and returns the response payload
 * (or `null` for notifications that expect no response).
 */
export async function handleMcpRequest(rawMessage: unknown): Promise<Record<string, unknown> | null> {
  if (!rawMessage || typeof rawMessage !== "object" || Array.isArray(rawMessage)) {
    return mcpError(null, -32600, "Invalid Request");
  }

  const msg = rawMessage as JsonRpcRequest;
  const isNotification = msg.id === undefined;

  if (typeof msg.method !== "string") {
    return isNotification ? null : mcpError(msg.id, -32600, "Missing method");
  }

  if (msg.method === "notifications/initialized" || msg.method.startsWith("notifications/")) {
    return null;
  }

  switch (msg.method) {
    case "initialize":
      return mcpSuccess(msg.id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "listingguard", version: "1.0.0" },
      });

    case "ping":
      return mcpSuccess(msg.id, {});

    case "tools/list":
      return mcpSuccess(msg.id, { tools: MCP_TOOLS });

    case "tools/call": {
      const toolName = String(msg.params?.name || "");
      const toolArgs = msg.params?.arguments;
      try {
        if (toolName === "listingguard_audit_token") {
          return mcpSuccess(msg.id, await runAuditTool(toolArgs));
        }
        if (toolName === "listingguard_verify_memo") {
          return mcpSuccess(msg.id, await runVerifyTool(toolArgs));
        }
        if (toolName === "listingguard_network_health") {
          return mcpSuccess(msg.id, await runHealthTool());
        }
        return mcpError(msg.id, -32601, `Unknown tool: ${toolName}`);
      } catch (err: any) {
        return mcpSuccess(msg.id, {
          isError: true,
          content: [{ type: "text", text: err?.message || "MCP tool execution failed" }],
        });
      }
    }

    default:
      return isNotification ? null : mcpError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

export function startMcpServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(JSON.stringify(mcpError(null, -32700, "Parse error")) + "\n");
      return;
    }

    const response = await handleMcpRequest(parsed);
    if (response !== null) {
      process.stdout.write(JSON.stringify(response) + "\n");
    }
  });
}

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  startMcpServer();
}
