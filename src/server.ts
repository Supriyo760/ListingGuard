import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { privateKeyToAccount } from "viem/accounts";
import { loadEnv, loadVerdictConfig } from "./config.js";
import {
  ApiKeyTelegraphProvider,
  resolveTelegraphProvider,
} from "./telegraph/provider.js";
import { checkNodeHealth } from "./telegraph/discovery.js";
import { ApplicationSchema, RunOptionsSchema } from "./telegraph/types.js";
import { Desk, type DeskEvent } from "./engine/desk.js";
import { evaluateVerdict } from "./engine/verdict.js";
import {
  createAndSignMemo,
  verifyMemo,
  saveMemoToFile,
  renderMemoText,
} from "./engine/memo.js";

const app = new Hono();
app.use("*", cors());

const env = loadEnv();
const verdictConfig = loadVerdictConfig();
const signerAddress = env.PRIVATE_KEY
  ? privateKeyToAccount(env.PRIVATE_KEY as `0x${string}`).address
  : null;

// In-memory memo store and active event streams
const SAFE_MEMO_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const MAX_STORED_MEMOS = 100;
const memosStore = new Map<string, any>();
const activeStreams = new Map<string, (event: DeskEvent | Record<string, unknown>) => void>();
let lastLiveRunAt = 0;

// Health endpoint
app.get("/api/health", async (c) => {
  const health = await checkNodeHealth(env.TELEGRAPH_NODE, signerAddress || undefined);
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

  return c.json({
    status: "ok",
    node: env.TELEGRAPH_NODE,
    backend: env.TELEGRAPH_BACKEND,
    diamondAddress: env.DIAMOND,
    signerAddress,
    signerConfigured: Boolean(env.PRIVATE_KEY),
    apiKeyConfigured: Boolean(env.TELEGRAPH_API_KEY),
    ...health,
    escrowAvailableMicroUsdc,
    escrowDepositedMicroUsdc,
  });
});

// Active configuration & backtest dataset metadata
app.get("/api/config", (c) => {
  let backtestCases: any[] = [];
  const backtestPath = path.resolve(process.cwd(), "data", "backtest.json");
  if (fs.existsSync(backtestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(backtestPath, "utf-8"));
      backtestCases = Array.isArray(parsed.cases) ? parsed.cases : [];
    } catch {
      backtestCases = [];
    }
  }
  return c.json({
    verdictConfig,
    backtestCases,
  });
});

// List saved memos on disk for dossier history
app.get("/api/memos", (c) => {
  const dir = path.resolve(process.cwd(), "data", "memos");
  const summaries: any[] = [];

  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(dir, file), "utf-8");
        const m = JSON.parse(raw);
        const receiptHashes: string[] = m?.verification?.receiptHashes || [];
        const isMock =
          receiptHashes.some((h) => String(h).startsWith("0xmock")) ||
          m?.checks?.some((ch: any) =>
            (ch.spend || []).some((sp: any) => String(sp.minerId || "").startsWith("mock_"))
          );
        summaries.push({
          id: m.id,
          createdAt: m.createdAt,
          tokenAddress: m.application?.tokenAddress,
          tokenSymbol: m.application?.tokenSymbol || null,
          chain: m.application?.chain || "ethereum",
          verdict: m.verdict,
          spentUsd: m.cost?.spentUsd ?? 0,
          checksCount: Array.isArray(m.checks) ? m.checks.length : 0,
          missingCount: Array.isArray(m.missingEvidence) ? m.missingEvidence.length : 0,
          signer: m.signer,
          isMock: Boolean(isMock),
        });
      } catch {
        // Ignore unreadable files
      }
    }
  }

  summaries.sort((a, b) => {
    const ta = new Date(a.createdAt).getTime() || 0;
    const tb = new Date(b.createdAt).getTime() || 0;
    return tb - ta;
  });
  return c.json({ memos: summaries.slice(0, 25) });
});

// Create and trigger a memo evaluation
app.post("/api/memo", async (c) => {
  try {
    const body = await c.req.json();
    const parsedApp = ApplicationSchema.safeParse(body.application || body);
    if (!parsedApp.success) {
      return c.json({ error: "Invalid application format", details: parsedApp.error.issues }, 400);
    }

    const useMock = Boolean(body.options?.mock);
    const preferredAuth =
      body.options?.authMode === "apikey" || body.options?.authMode === "escrow"
        ? (body.options.authMode as "apikey" | "escrow")
        : undefined;
    const parsedOptionsRes = RunOptionsSchema.partial().safeParse(body.options || {});
    if (!parsedOptionsRes.success) {
      return c.json({ error: "Invalid run options", details: parsedOptionsRes.error.issues }, 400);
    }
    const parsedOptions = parsedOptionsRes.data;

    let resolved;
    try {
      resolved = resolveTelegraphProvider({
        nodeUrl: env.TELEGRAPH_NODE,
        backendUrl: env.TELEGRAPH_BACKEND,
        privateKey: env.PRIVATE_KEY,
        apiKey: env.TELEGRAPH_API_KEY,
        mock: useMock,
        preferredAuth,
      });
    } catch (authErr: any) {
      return c.json({ error: authErr.message }, 400);
    }

    if (!useMock && Date.now() - lastLiveRunAt < 5000) {
      return c.json(
        { error: "Rate limit: wait 5 seconds between live Telegraph runs." },
        429
      );
    }
    if (!useMock) {
      lastLiveRunAt = Date.now();
    }

    const memoId = `memo_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const provider = resolved.provider;

    const desk = new Desk(provider);

    // Cap in-memory store size
    if (memosStore.size >= MAX_STORED_MEMOS) {
      const oldestKey = memosStore.keys().next().value;
      if (oldestKey) memosStore.delete(oldestKey);
    }

    // Initial state
    memosStore.set(memoId, {
      id: memoId,
      status: "running",
      events: [] as DeskEvent[],
      memo: null,
      durationMs: undefined as number | undefined,
      error: null,
    });

    // Handle desk events (hold desk_completed until memo is verdicted + signed)
    desk.on("event", (evt: DeskEvent) => {
      if (evt.type === "desk_completed") {
        return;
      }
      const stored = memosStore.get(memoId);
      if (stored) {
        stored.events.push(evt);
      }
      const listener = activeStreams.get(memoId);
      if (listener) {
        listener(evt);
      }
    });

    // Run asynchronously
    (async () => {
      try {
        const runResult = await desk.run(parsedApp.data, parsedOptions);
        const verdictResult = evaluateVerdict(
          parsedApp.data,
          runResult.checks,
          verdictConfig
        );

        const privateKey =
          (env.PRIVATE_KEY as `0x${string}`) ||
          "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

        const memo = await createAndSignMemo({
          id: memoId,
          application: parsedApp.data,
          checks: runResult.checks,
          verdict: verdictResult.verdict,
          reasons: verdictResult.reasons,
          missingEvidence: verdictResult.missingEvidence,
          budgetUsd: runResult.budgetUsd,
          spentUsd: runResult.totalSpentUsd,
          skipped: runResult.skipped,
          durationMs: runResult.durationMs,
          privateKey,
        });

        saveMemoToFile(memo);

        const stored = memosStore.get(memoId);
        if (stored) {
          stored.status = "completed";
          stored.memo = memo;
          stored.durationMs = runResult.durationMs;
        }

        const listener = activeStreams.get(memoId);
        if (listener) {
          listener({
            type: "desk_completed",
            checkId: "all",
            totalSpentUsd: runResult.totalSpentUsd,
            remainingChecks: 0,
            data: memo,
          });
          activeStreams.delete(memoId);
        }
      } catch (err: any) {
        const stored = memosStore.get(memoId);
        if (stored) {
          stored.status = "failed";
          stored.error = err.message;
        }
        const listener = activeStreams.get(memoId);
        if (listener) {
          listener({
            type: "desk_failed",
            checkId: "all",
            totalSpentUsd: 0,
            remainingChecks: 0,
            data: { error: err.message || "Unexpected desk failure" },
          });
          activeStreams.delete(memoId);
        }
      }
    })();

    return c.json({ id: memoId, status: "processing" }, 202);
  } catch (err: any) {
    return c.json({ error: err.message || "Failed to start memo analysis" }, 500);
  }
});

// SSE endpoint for live updates
app.get("/api/memo/:id/events", (c) => {
  const memoId = c.req.param("id");
  if (!SAFE_MEMO_ID.test(memoId)) {
    return c.text("Invalid memo ID", 400);
  }
  const stored = memosStore.get(memoId);
  if (!stored) {
    return c.text("Memo not found", 404);
  }

  return streamSSE(c, async (stream) => {
    let replayedCount = 0;
    let streamClosed = false;

    const listener = async (evt: DeskEvent | Record<string, unknown>) => {
      if (streamClosed) return;
      try {
        await stream.writeSSE({
          event: String(evt.type),
          data: JSON.stringify(evt),
        });
      } catch {
        streamClosed = true;
      }
    };

    // Attach listener BEFORE flushing buffer so no in-flight events are missed
    activeStreams.set(memoId, listener);

    stream.onAbort(() => {
      streamClosed = true;
      activeStreams.delete(memoId);
    });

    while (replayedCount < stored.events.length && !streamClosed) {
      const evt = stored.events[replayedCount++];
      await stream.writeSSE({
        event: evt.type,
        data: JSON.stringify(evt),
      });
    }

    if (stored.status === "completed" && stored.memo && !streamClosed) {
      activeStreams.delete(memoId);
      await stream.writeSSE({
        event: "desk_completed",
        data: JSON.stringify({
          type: "desk_completed",
          data: stored.memo,
          totalSpentUsd: stored.memo.cost.spentUsd,
        }),
      });
      return;
    }

    if (stored.status === "failed" && !streamClosed) {
      activeStreams.delete(memoId);
      await stream.writeSSE({
        event: "desk_failed",
        data: JSON.stringify({
          type: "desk_failed",
          data: { error: stored.error || "Execution failed" },
        }),
      });
      return;
    }

    // Keep stream open while running
    while (stored.status === "running" && !streamClosed) {
      await new Promise((r) => setTimeout(r, 500));
    }
    activeStreams.delete(memoId);
  });
});

// Get Memo JSON
app.get("/api/memo/:id", (c) => {
  const memoId = c.req.param("id");
  if (!SAFE_MEMO_ID.test(memoId)) {
    return c.json({ error: "Invalid memo ID" }, 400);
  }
  const stored = memosStore.get(memoId);
  if (stored && stored.memo) {
    return c.json(stored.memo);
  }

  // Check on disk
  const filePath = path.resolve(process.cwd(), "data", "memos", `${memoId}.json`);
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf-8");
    return c.json(JSON.parse(raw));
  }

  return c.json({ error: "Memo not found" }, 404);
});

// Get text/HTML rendered view
app.get("/api/memo/:id/view", (c) => {
  const memoId = c.req.param("id");
  if (!SAFE_MEMO_ID.test(memoId)) {
    return c.text("Invalid memo ID", 400);
  }
  const stored = memosStore.get(memoId);
  let memo = stored?.memo;

  if (!memo) {
    const filePath = path.resolve(process.cwd(), "data", "memos", `${memoId}.json`);
    if (fs.existsSync(filePath)) {
      memo = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    }
  }

  if (!memo) {
    return c.text("Memo not found", 404);
  }

  const durationSec =
    stored?.durationMs !== undefined ? Number((stored.durationMs / 1000).toFixed(1)) : undefined;
  const text = renderMemoText(memo, durationSec);
  return c.text(text);
});

// Verify endpoint
app.post("/api/verify", async (c) => {
  try {
    const memo = await c.req.json();
    if (!memo || typeof memo !== "object" || Array.isArray(memo)) {
      return c.json({ valid: false, error: "Request body must be a JSON memo object" }, 400);
    }
    const result = await verifyMemo(memo);
    return c.json(result);
  } catch (err: any) {
    return c.json({ valid: false, error: err.message }, 400);
  }
});

// Serve static web/index.html
app.get("/", (c) => {
  const htmlPath = path.resolve(process.cwd(), "web", "index.html");
  if (fs.existsSync(htmlPath)) {
    return c.html(fs.readFileSync(htmlPath, "utf-8"));
  }
  return c.text("ListingGuard Web UI coming up...");
});

const port = env.PORT || 8787;
console.log(`\n=================================================`);
console.log(` ListingGuard Desk Server running at http://localhost:${port}`);
console.log(` API & SSE active | Telegraph Node: ${env.TELEGRAPH_NODE}`);
console.log(`=================================================\n`);

serve({
  fetch: app.fetch,
  port,
});
