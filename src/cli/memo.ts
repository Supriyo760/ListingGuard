import { loadEnv, loadVerdictConfig } from "../config.js";
import { resolveTelegraphProvider } from "../telegraph/provider.js";
import { Desk } from "../engine/desk.js";
import { evaluateVerdict } from "../engine/verdict.js";
import {
  createAndSignMemo,
  renderMemoText,
  saveMemoToFile,
} from "../engine/memo.js";
import { ApplicationSchema, type Application, type DisclosedWallet } from "../telegraph/types.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0].startsWith("-")) {
    console.log("Usage: npm run memo -- <tokenAddress> [options]");
    console.log("Options:");
    console.log("  --chain=<ethereum|polygon|arbitrum>   Default: ethereum");
    console.log("  --symbol=<string>                     e.g. GUARD");
    console.log("  --budget=<number>                     e.g. 1.0 (USD cap, default 1.0)");
    console.log("  --crosscheck                          Enable dual-miner cross checking");
    console.log("  --social=<handle>                     Project Twitter/X handle");
    console.log("  --repo=<url>                          GitHub repository URL");
    console.log("  --wallets=<label:0xAddr,...>          Disclosed team/treasury wallets");
    console.log("  --names=<Name1,Name2,...>             Core team names for sanctions screening");
    console.log("  --apikey                              Prefer Anjoman TELEGRAPH_API_KEY over wallet");
    console.log("  --mock                                Use offline mock provider for testing");
    process.exit(1);
  }

  const tokenAddress = args[0];
  let chain: "ethereum" | "polygon" | "arbitrum" = "ethereum";
  let tokenSymbol: string | undefined;
  let budgetUsd = 1.0;
  let crosscheck = false;
  let socialHandle: string | undefined;
  let repoUrl: string | undefined;
  const disclosedWallets: DisclosedWallet[] = [];
  const teamNames: string[] = [];
  let useMock = false;
  let preferApiKey = false;

  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--chain=")) chain = a.slice(8) as any;
    else if (a.startsWith("--symbol=")) tokenSymbol = a.slice(9);
    else if (a.startsWith("--budget=")) budgetUsd = parseFloat(a.slice(9));
    else if (a === "--crosscheck") crosscheck = true;
    else if (a.startsWith("--social=")) socialHandle = a.slice(9);
    else if (a.startsWith("--repo=")) repoUrl = a.slice(7);
    else if (a === "--mock") useMock = true;
    else if (a === "--apikey") preferApiKey = true;
    else if (a.startsWith("--wallets=")) {
      const parts = a.slice(10).split(",");
      for (const p of parts) {
        const [label, addr] = p.split(":");
        if (label && addr) disclosedWallets.push({ label, address: addr });
      }
    } else if (a.startsWith("--names=")) {
      teamNames.push(...a.slice(8).split(",").map((s) => s.trim()).filter(Boolean));
    }
  }

  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    console.error(`Error: Invalid --budget value. Must be a positive number.`);
    process.exit(1);
  }

  const parsedApp = ApplicationSchema.safeParse({
    chain,
    tokenAddress,
    tokenSymbol,
    disclosedWallets,
    teamNames,
    socialHandle,
    repoUrl,
  });
  if (!parsedApp.success) {
    console.error("Error: Invalid application parameters:");
    for (const issue of parsedApp.error.issues) {
      console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exit(1);
  }
  const application: Application = parsedApp.data;

  const env = loadEnv();
  const verdictConfig = loadVerdictConfig();

  const hasLiveCreds = Boolean(env.PRIVATE_KEY || env.TELEGRAPH_API_KEY);
  if (!useMock && !hasLiveCreds) {
    console.log(
      "[Notice] Neither PRIVATE_KEY nor TELEGRAPH_API_KEY in .env — defaulting to MockTelegraphProvider."
    );
    useMock = true;
  }

  const { provider, mode } = resolveTelegraphProvider({
    nodeUrl: env.TELEGRAPH_NODE,
    backendUrl: env.TELEGRAPH_BACKEND,
    privateKey: env.PRIVATE_KEY,
    apiKey: env.TELEGRAPH_API_KEY,
    mock: useMock,
    preferredAuth: preferApiKey ? "apikey" : undefined,
  });

  const privateKeyToUse =
    env.PRIVATE_KEY ||
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

  const providerLabel =
    mode === "mock"
      ? "Offline Mock Provider"
      : mode === "apikey"
      ? "Live Anjoman API Key (Escrow)"
      : "Live Sepolia Escrow (EIP-191)";

  console.log(`\n=======================================================`);
  console.log(` Starting ListingGuard Desk for: ${tokenAddress}`);
  console.log(` Provider : ${providerLabel}`);
  console.log(` Budget   : $${budgetUsd.toFixed(2)} USD | Cross-check: ${crosscheck ? "ON" : "OFF"}`);
  console.log(`=======================================================\n`);

  const desk = new Desk(provider);

  desk.on("event", (evt) => {
    if (evt.type === "check_started") {
      console.log(`[>>] Checking: ${evt.checkId.padEnd(24)} (${evt.intent})`);
    } else if (evt.type === "check_done") {
      console.log(`[OK] Finished: ${evt.checkId.padEnd(24)} | Cost: $${(evt.costUsd || 0).toFixed(4)}`);
    } else if (evt.type === "check_failed") {
      console.log(`[!!] FAILED  : ${evt.checkId.padEnd(24)} | Reason: ${(evt.data as any)?.error}`);
    } else if (evt.type === "check_skipped") {
      console.log(`[--] Skipped : ${evt.checkId.padEnd(24)} | Reason: ${(evt.data as any)?.reason}`);
    }
  });

  const runResult = await desk.run(application, {
    budgetUsd,
    crosscheck,
    perAskBudgetMicro: verdictConfig.defaults.perAskBudgetMicro,
    deadlineMs: verdictConfig.defaults.deadlineMs,
  });

  const verdictResult = evaluateVerdict(application, runResult.checks, verdictConfig);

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
    privateKey: privateKeyToUse as `0x${string}`,
  });

  const savedPath = saveMemoToFile(memo);
  const textOutput = renderMemoText(memo, Number((runResult.durationMs / 1000).toFixed(1)));

  console.log(textOutput);
  console.log(`Saved Memo JSON to: ${savedPath}\n`);
}

main().catch((err) => {
  console.error("Memo generation failed:", err);
  process.exit(1);
});
