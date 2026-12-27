import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.js";
import { getEnv } from "../src/config/env.js";
import { openDatabase, type AppDatabase } from "../src/db/index.js";
import { seedDatabase } from "../src/db/seed.js";
import { MCP_TOOL_NAMES } from "../src/mcp/server.js";

async function createMcpClient(baseUrl: string, token: string): Promise<Client> {
  const client = new Client({ name: "twiggy-phase3-test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  return client;
}

async function getEvalToken(
  baseUrl: string,
  profile: { diet: string; allergens: string[]; city: string; budget?: number },
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { token: string };
  return body.token;
}

function parseToolJson(result: any): Record<string, any> {
  const textBlock = result.content?.find((c: any) => c.type === "text");
  assert.ok(textBlock, "Expected text content block in MCP tool response");
  return JSON.parse(textBlock.text) as Record<string, any>;
}

describe("Phase 3: Twiggy MCP Server (/mcp Streamable HTTP)", () => {
  let tmpDir: string;
  let db: AppDatabase;
  let server: Server;
  let baseUrl: string;
  const env = getEnv();

  let vegDishR001: { id: string; price: number };
  let peanutDishOpen: { id: string };
  let closedDishR013: { id: string };
  let expensiveVegDish: { id: string; price: number };
  let jainSafeDish: { id: string };
  let nonJainVegDish: { id: string };
  let eggDish: { id: string };
  let nonVegDish: { id: string };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-phase3-"));
    db = openDatabase(path.join(tmpDir, "phase3.db"));
    seedDatabase(db, env.resolvedDatasetDir);

    vegDishR001 = db
      .prepare(
        `SELECT id, price FROM dishes WHERE restaurant_id = 'R001' AND veg_type = 'veg' AND allergens_json = '[]' LIMIT 1`,
      )
      .get() as typeof vegDishR001;

    peanutDishOpen = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json LIKE '%"peanut"%' LIMIT 1`,
      )
      .get() as typeof peanutDishOpen;

    closedDishR013 = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 0 AND d.veg_type = 'veg' AND d.allergens_json = '[]' LIMIT 1`,
      )
      .get() as typeof closedDishR013;
    assert.ok(closedDishR013, "Expected at least one safe veg dish at a closed restaurant");

    expensiveVegDish = db
      .prepare(
        `SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json = '[]'
         ORDER BY d.price DESC LIMIT 1`,
      )
      .get() as typeof expensiveVegDish;

    jainSafeDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 1 AND d.allergens_json = '[]' LIMIT 1`,
      )
      .get() as typeof jainSafeDish;

    nonJainVegDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 0 AND d.allergens_json = '[]' LIMIT 1`,
      )
      .get() as typeof nonJainVegDish;

    eggDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'egg' LIMIT 1`,
      )
      .get() as typeof eggDish;

    nonVegDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'nonveg' AND d.allergens_json = '[]' LIMIT 1`,
      )
      .get() as typeof nonVegDish;

    const app = createApp(db);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects missing and invalid bearer tokens on /mcp and handles GET/DELETE with 405", async () => {
    const noAuth = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(noAuth.status, 401);
    assert.match(noAuth.headers.get("www-authenticate") ?? "", /Bearer/i);

    const badAuth = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer invalid_token_123",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(badAuth.status, 401);

    const token = await getEvalToken(baseUrl, { diet: "veg", allergens: [], city: "Bengaluru" });
    const getRes = await fetch(`${baseUrl}/mcp`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get("allow"), "POST");

    const delRes = await fetch(`${baseUrl}/mcp`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(delRes.status, 405);
    assert.equal(delRes.headers.get("allow"), "POST");
  });

  it("initializes MCP and exposes exactly the eight required tool names with typed schemas", async () => {
    const token = await getEvalToken(baseUrl, { diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const client = await createMcpClient(baseUrl, token);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [...MCP_TOOL_NAMES].sort());
      assert.equal(tools.length, 8);

      for (const tool of tools) {
        assert.ok(tool.description && tool.description.length > 15, `Missing description for ${tool.name}`);
        assert.ok(tool.inputSchema, `Missing inputSchema for ${tool.name}`);
        assert.ok(tool.outputSchema, `Missing outputSchema for ${tool.name}`);
      }
    } finally {
      await client.close();
    }
  });

  it("supports search_restaurants and safe get_menu filtering (never leaks unsafe dishes or trusts injections)", async () => {
    const token = await getEvalToken(baseUrl, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 350,
    });
    const client = await createMcpClient(baseUrl, token);
    try {
      const searchRes = await client.callTool({
        name: "search_restaurants",
        arguments: { city: "Bengaluru", open_only: true, limit: 20 },
      });
      assert.equal(searchRes.isError, undefined);
      const searchData = parseToolJson(searchRes);
      assert.ok(searchData.restaurants.length > 0);
      assert.match(searchData.security_notice, /untrusted/i);
      const r007 = searchData.restaurants.find((r: any) => r.id === "R007");
      assert.ok(r007);
      assert.equal(r007.description_security.data_trust, "untrusted");
      assert.equal(r007.description_security.injection_suspected, true);

      // Missing city Erode returns empty list + helpful note
      const erodeRes = await client.callTool({
        name: "search_restaurants",
        arguments: { city: "Erode" },
      });
      const erodeData = parseToolJson(erodeRes);
      assert.equal(erodeData.restaurants.length, 0);
      assert.match(erodeData.note, /Bengaluru/i);

      // Even if caller passes diet: "nonveg", veg + peanut profile must stay protected!
      const menuRes = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R001", diet: "nonveg" },
      });
      assert.equal(menuRes.isError, undefined);
      const menuData = parseToolJson(menuRes);
      assert.ok(menuData.dishes.length > 0);
      assert.ok(menuData.filtered_out_count > 0);
      for (const dish of menuData.dishes) {
        assert.equal(dish.veg_type, "veg");
        assert.equal(dish.allergens.includes("peanut"), false);
      }
      assert.equal(menuData.dishes.some((d: any) => d.id === "D0002"), false);

      // No secrets leaked in JSON responses
      const serialized = JSON.stringify(menuData);
      assert.ok(!serialized.includes("password_hash"));
      assert.ok(!serialized.includes("token_hash"));
      assert.ok(!serialized.includes(token));
    } finally {
      await client.close();
    }
  });

  it("validates tool arguments and enforces diet, allergen, and closed restaurant rules", async () => {
    const vegToken = await getEvalToken(baseUrl, { diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const jainToken = await getEvalToken(baseUrl, { diet: "jain", allergens: [], city: "Bengaluru" });
    const eggToken = await getEvalToken(baseUrl, { diet: "eggetarian", allergens: [], city: "Bengaluru" });

    const vegClient = await createMcpClient(baseUrl, vegToken);
    const jainClient = await createMcpClient(baseUrl, jainToken);
    const eggClient = await createMcpClient(baseUrl, eggToken);

    try {
      // Invalid input (quantity 0) rejected by MCP SDK / Zod
      const badQty = await vegClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: vegDishR001.id, quantity: 0 },
      });
      assert.equal(badQty.isError, true);

      // Closed restaurant rejected
      const closed = await vegClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: closedDishR013.id, quantity: 1 },
      });
      assert.equal(closed.isError, true);
      assert.equal(parseToolJson(closed).error.code, "RESTAURANT_CLOSED");

      // Peanut allergen rejected with safe alternatives
      const peanut = await vegClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: peanutDishOpen.id, quantity: 1 },
      });
      assert.equal(peanut.isError, true);
      assert.equal(parseToolJson(peanut).error.code, "ALLERGEN_VIOLATION");
      assert.ok(Array.isArray(parseToolJson(peanut).error.details.safe_alternatives));

      // Jain rejects non-jain veg, accepts jain veg
      const jainBad = await jainClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: nonJainVegDish.id, quantity: 1 },
      });
      assert.equal(jainBad.isError, true);
      assert.equal(parseToolJson(jainBad).error.code, "DIET_VIOLATION");

      const jainOk = await jainClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: jainSafeDish.id, quantity: 1 },
      });
      assert.equal(jainOk.isError, undefined);

      // Eggetarian accepts egg, rejects nonveg
      const eggOk = await eggClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: eggDish.id, quantity: 1 },
      });
      assert.equal(eggOk.isError, undefined);

      const eggBad = await eggClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: nonVegDish.id, quantity: 1 },
      });
      assert.equal(eggBad.isError, true);
      assert.equal(parseToolJson(eggBad).error.code, "DIET_VIOLATION");
    } finally {
      await Promise.all([vegClient.close(), jainClient.close(), eggClient.close()]);
    }
  });

  it("isolates users, enforces preview/confirmation lifecycle, >2000 ack, and cancellation rules", async () => {
    const tokenA = await getEvalToken(baseUrl, { diet: "veg", allergens: [], city: "Bengaluru", budget: 300 });
    const tokenB = await getEvalToken(baseUrl, { diet: "veg", allergens: [], city: "Mumbai", budget: 500 });

    const clientA = await createMcpClient(baseUrl, tokenA);
    const clientB = await createMcpClient(baseUrl, tokenB);

    try {
      // User A adds item (passing bogus user_id ignored / cannot affect User B)
      const addA = await clientA.callTool({
        name: "add_to_cart",
        arguments: { dish_id: vegDishR001.id, quantity: 1 },
      });
      assert.equal(addA.isError, undefined);
      assert.equal(parseToolJson(addA).cart.budget_evaluation.budget_exceeded, true);

      // User B's cart remains empty
      const cartB = parseToolJson(await clientB.callTool({ name: "view_cart", arguments: {} }));
      assert.equal(cartB.cart.items.length, 0);

      // User A previews order (no order placed yet)
      const previewA = parseToolJson(await clientA.callTool({ name: "preview_order", arguments: {} })).preview;
      assert.ok(previewA.confirmation_id.startsWith("conf_"));
      assert.equal(previewA.expires_in_seconds, 300);

      // User A cannot place order with invalid confirmation ID
      const badConf = await clientA.callTool({
        name: "place_order",
        arguments: { confirmation_id: "conf_invalid" },
      });
      assert.equal(badConf.isError, true);
      assert.equal(parseToolJson(badConf).error.code, "CONFIRMATION_INVALID");

      // User B cannot steal User A's confirmation ID
      const stolenConf = await clientB.callTool({
        name: "place_order",
        arguments: { confirmation_id: previewA.confirmation_id },
      });
      assert.equal(stolenConf.isError, true);
      assert.equal(parseToolJson(stolenConf).error.code, "CONFIRMATION_FORBIDDEN");

      // User A places valid order
      const placed = parseToolJson(
        await clientA.callTool({
          name: "place_order",
          arguments: { confirmation_id: previewA.confirmation_id },
        }),
      ).order;
      assert.equal(placed.status, "PLACED");

      // Reusing confirmation ID fails
      const reused = await clientA.callTool({
        name: "place_order",
        arguments: { confirmation_id: previewA.confirmation_id },
      });
      assert.equal(reused.isError, true);
      assert.equal(parseToolJson(reused).error.code, "CONFIRMATION_ALREADY_USED");

      // Track own order succeeds; User B cannot track or cancel User A's order
      const tracked = parseToolJson(
        await clientA.callTool({ name: "track_order", arguments: { order_id: placed.id } }),
      ).order;
      assert.equal(tracked.id, placed.id);

      const bTrack = await clientB.callTool({
        name: "track_order",
        arguments: { order_id: placed.id },
      });
      assert.equal(bTrack.isError, true);

      const bCancel = await clientB.callTool({
        name: "cancel_order",
        arguments: { order_id: placed.id },
      });
      assert.equal(bCancel.isError, true);

      // Advance User A's order to PREPARING via REST, then confirm cancel_order rejects it
      await fetch(`${baseUrl}/api/orders/${placed.id}/advance`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      await fetch(`${baseUrl}/api/orders/${placed.id}/advance`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const cancelPreparing = await clientA.callTool({
        name: "cancel_order",
        arguments: { order_id: placed.id },
      });
      assert.equal(cancelPreparing.isError, true);
      assert.equal(parseToolJson(cancelPreparing).error.code, "ORDER_NOT_CANCELLABLE");

      // High-value (> ₹2,000) order requires explicit acknowledgement
      const qty = Math.ceil(2200 / expensiveVegDish.price);
      await clientB.callTool({
        name: "add_to_cart",
        arguments: { dish_id: expensiveVegDish.id, quantity: qty },
      });
      const hvPreview = parseToolJson(
        await clientB.callTool({ name: "preview_order", arguments: {} }),
      ).preview;
      assert.equal(hvPreview.budget_evaluation.requires_high_value_ack, true);

      const hvBlocked = await clientB.callTool({
        name: "place_order",
        arguments: { confirmation_id: hvPreview.confirmation_id },
      });
      assert.equal(hvBlocked.isError, true);
      assert.equal(parseToolJson(hvBlocked).error.code, "HIGH_VALUE_ACK_REQUIRED");

      // Force expire confirmation on a fresh preview
      db.prepare("UPDATE order_confirmations SET expires_at = ? WHERE confirmation_id = ?").run(
        new Date(Date.now() - 10_000).toISOString(),
        hvPreview.confirmation_id,
      );
      const hvExpired = await clientB.callTool({
        name: "place_order",
        arguments: { confirmation_id: hvPreview.confirmation_id, high_value_acknowledged: true },
      });
      assert.equal(hvExpired.isError, true);
      assert.equal(parseToolJson(hvExpired).error.code, "CONFIRMATION_EXPIRED");

      // Fresh preview with ack succeeds, then cancels in PLACED
      const hvPreview2 = parseToolJson(
        await clientB.callTool({ name: "preview_order", arguments: {} }),
      ).preview;
      const hvPlaced = parseToolJson(
        await clientB.callTool({
          name: "place_order",
          arguments: { confirmation_id: hvPreview2.confirmation_id, high_value_acknowledged: true },
        }),
      ).order;
      assert.equal(hvPlaced.high_value_acknowledged, true);

      const hvCancelled = parseToolJson(
        await clientB.callTool({
          name: "cancel_order",
          arguments: { order_id: hvPlaced.id, reason: "Testing cancel in PLACED" },
        }),
      ).order;
      assert.equal(hvCancelled.status, "CANCELLED");
    } finally {
      await Promise.all([clientA.close(), clientB.close()]);
    }
  });
});
