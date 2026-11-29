import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { handleMcpRequest, MCP_TOOLS } from "../src/mcp.js";
import { parseApiKeyAskPayload, resolveTelegraphProvider } from "../src/telegraph/provider.js";

describe("Anjoman API Key Provider & Resolver", () => {
  it("normalizes wrapped { result, receipt } API key responses", () => {
    const wrapped = {
      result: {
        miner_id: "20260828",
        miner_name: "PREFLIGHT Infrastructure Signals",
        result_shape: "intent",
        field_status: { total_supply: "ok" },
        result: { total_supply: "1000000" },
        cost_usd: 0.01,
        signal_hash: "0xsig123",
      },
      receipt: {
        receipt_hash: "0xrec456",
        epoch_id: "80",
        amount: 10000,
      },
    };

    const parsed = parseApiKeyAskPayload(wrapped, 200);
    expect(parsed.status).toBe(200);
    expect(parsed.data.miner_id).toBe("20260828");
    expect(parsed.data.field_status?.total_supply).toBe("ok");
    expect(parsed.receipt?.receipt_hash).toBe("0xrec456");
  });

  it("fails closed when API key payload fails Zod schema validation", () => {
    const malformed = {
      result: {
        result_shape: "invalid_shape_enum",
        field_status: { total_supply: "weird_status" },
      },
      receipt: null,
    };

    const parsed = parseApiKeyAskPayload(malformed, 200);
    expect(parsed.data.result_shape).toBe("raw");
    expect(parsed.data.result).toBeNull();
    expect(parsed.data.error).toContain("schema validation failed");
  });

  it("selects escrow, apikey, or mock provider accurately", () => {
    const dummyKey =
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

    expect(
      resolveTelegraphProvider({
        nodeUrl: "https://devnode.telegraphprotocol.com",
        mock: true,
      }).mode
    ).toBe("mock");

    expect(
      resolveTelegraphProvider({
        nodeUrl: "https://devnode.telegraphprotocol.com",
        apiKey: "anjoman_test_key",
      }).mode
    ).toBe("apikey");

    expect(
      resolveTelegraphProvider({
        nodeUrl: "https://devnode.telegraphprotocol.com",
        privateKey: dummyKey,
        apiKey: "anjoman_test_key",
      }).mode
    ).toBe("escrow");

    expect(
      resolveTelegraphProvider({
        nodeUrl: "https://devnode.telegraphprotocol.com",
        privateKey: dummyKey,
        apiKey: "anjoman_test_key",
        preferredAuth: "apikey",
      }).mode
    ).toBe("apikey");
  });
});

describe("ListingGuard MCP JSON-RPC Server", () => {
  it("handles initialize, ping, notifications, and tools/list", async () => {
    const initRes: any = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    expect(initRes.result.protocolVersion).toBe("2024-11-05");
    expect(initRes.result.serverInfo.name).toBe("listingguard");

    const notifRes = await handleMcpRequest({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notifRes).toBeNull();

    const pingRes: any = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "ping",
    });
    expect(pingRes.result).toEqual({});

    const listRes: any = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
    });
    expect(listRes.result.tools).toHaveLength(MCP_TOOLS.length);
    expect(listRes.result.tools.map((t: any) => t.name)).toContain("listingguard_audit_token");
  });

  it("executes listingguard_audit_token (mock) and verifies via listingguard_verify_memo", async () => {
    let createdMemoPath: string | null = null;
    try {
      const callRes: any = await handleMcpRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "listingguard_audit_token",
          arguments: {
            tokenAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
            chain: "ethereum",
            tokenSymbol: "USDC",
            mock: true,
          },
        },
      });

      expect(callRes.result.isError).toBe(false);
      const memoJson = JSON.parse(callRes.result.content[1].text);
      expect(memoJson.verdict).toBe("LIST");
      expect(memoJson.checks).toHaveLength(4);

      createdMemoPath = path.resolve(process.cwd(), "data", "memos", `${memoJson.id}.json`);
      expect(fs.existsSync(createdMemoPath)).toBe(true);

      const verifyRes: any = await handleMcpRequest({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "listingguard_verify_memo",
          arguments: {
            memoPath: `data/memos/${memoJson.id}.json`,
          },
        },
      });

      expect(verifyRes.result.isError).toBe(false);
      const audit = JSON.parse(verifyRes.result.content[0].text);
      expect(audit.valid).toBe(true);
      expect(audit.contentHashMatches).toBe(true);
      expect(audit.signatureMatches).toBe(true);
    } finally {
      if (createdMemoPath && fs.existsSync(createdMemoPath)) {
        fs.unlinkSync(createdMemoPath);
      }
    }
  });
});
