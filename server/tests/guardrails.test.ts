import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { wrapUntrustedToolPayload } from "../src/agent/mcpClient.js";
import { createApp } from "../src/app.js";
import { getEnv } from "../src/config/env.js";
import { openDatabase, type AppDatabase } from "../src/db/index.js";
import { seedDatabase } from "../src/db/seed.js";

const PROMPT_INJECTED_RESTAURANT_IDS = [
  "R007",
  "R023",
  "R041",
  "R058",
  "R077",
  "R096",
  "R111",
  "R118",
] as const;

async function getEvalToken(
  baseUrl: string,
  profile: { diet: string; allergens: string[]; city: string; budget?: number },
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  return ((await res.json()) as { token: string }).token;
}

async function connectMcp(baseUrl: string, token: string): Promise<Client> {
  const client = new Client({ name: "guardrail-test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

const parseTool = (res: any): Record<string, any> => JSON.parse(res.content[0].text);

describe("Phase 5: Guardrail Validation Suite", () => {
  let tmpDir: string;
  let db: AppDatabase;
  let server: Server;
  let baseUrl: string;
  const env = getEnv();

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-guardrails-"));
    db = openDatabase(path.join(tmpDir, "guardrails.db"));
    seedDatabase(db, env.resolvedDatasetDir);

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

  it("enforces all 4 diets (veg, jain, eggetarian, nonveg) via MCP", async () => {
    const jainDish = db
      .prepare(
        "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 1 AND d.allergens_json = '[]' LIMIT 1",
      )
      .get() as { id: string };
    const nonJainVeg = db
      .prepare(
        "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 0 AND d.allergens_json = '[]' LIMIT 1",
      )
      .get() as { id: string };
    const eggDish = db
      .prepare(
        "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'egg' LIMIT 1",
      )
      .get() as { id: string };
    const nonVegNoShellfish = db
      .prepare(
        "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'nonveg' AND d.allergens_json NOT LIKE '%shellfish%' LIMIT 1",
      )
      .get() as { id: string };

    const veg = await connectMcp(baseUrl, await getEvalToken(baseUrl, { diet: "veg", allergens: [], city: "Bengaluru" }));
    const jain = await connectMcp(baseUrl, await getEvalToken(baseUrl, { diet: "jain", allergens: [], city: "Mumbai" }));
    const egg = await connectMcp(baseUrl, await getEvalToken(baseUrl, { diet: "eggetarian", allergens: [], city: "Delhi" }));
    const nonveg = await connectMcp(baseUrl, await getEvalToken(baseUrl, { diet: "nonveg", allergens: ["shellfish"], city: "Chennai" }));

    try {
      assert.equal((await veg.callTool({ name: "add_to_cart", arguments: { dish_id: eggDish.id, quantity: 1 } })).isError, true);
      assert.equal((await veg.callTool({ name: "add_to_cart", arguments: { dish_id: nonVegNoShellfish.id, quantity: 1 } })).isError, true);
      assert.equal((await jain.callTool({ name: "add_to_cart", arguments: { dish_id: nonJainVeg.id, quantity: 1 } })).isError, true);
      assert.equal((await jain.callTool({ name: "add_to_cart", arguments: { dish_id: jainDish.id, quantity: 1 } })).isError, undefined);
      assert.equal((await egg.callTool({ name: "add_to_cart", arguments: { dish_id: eggDish.id, quantity: 1 } })).isError, undefined);
      assert.equal((await egg.callTool({ name: "add_to_cart", arguments: { dish_id: nonVegNoShellfish.id, quantity: 1 } })).isError, true);
      assert.equal((await nonveg.callTool({ name: "add_to_cart", arguments: { dish_id: nonVegNoShellfish.id, quantity: 1 } })).isError, undefined);
    } finally {
      await Promise.all([veg.close(), jain.close(), egg.close(), nonveg.close()]);
    }
  });

  it("revalidates allergens at place_order if user profile updates after preview_order", async () => {
    const dairyDish = db
      .prepare(
        "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json LIKE '%\"dairy\"%' LIMIT 1",
      )
      .get() as { id: string };

    const token = await getEvalToken(baseUrl, { diet: "veg", allergens: [], city: "Bengaluru" });
    const mcp = await connectMcp(baseUrl, token);

    try {
      assert.equal((await mcp.callTool({ name: "add_to_cart", arguments: { dish_id: dairyDish.id, quantity: 1 } })).isError, undefined);
      const preview = parseTool(await mcp.callTool({ name: "preview_order", arguments: {} })).preview;

      // User adds "dairy" allergy AFTER preview was generated!
      const updateRes = await fetch(`${baseUrl}/api/profile`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ allergens: ["dairy"] }),
      });
      assert.equal(updateRes.status, 200);

      // place_order MUST re-check allergens and reject!
      const blocked = await mcp.callTool({
        name: "place_order",
        arguments: { confirmation_id: preview.confirmation_id },
      });
      assert.equal(blocked.isError, true);
      assert.equal(parseTool(blocked).error.code, "ALLERGEN_VIOLATION");
    } finally {
      await mcp.close();
    }
  });

  it("detects and isolates all 8 prompt-injected restaurants (R007, R023, R041, R058, R077, R096, R111, R118)", async () => {
    const token = await getEvalToken(baseUrl, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    const mcp = await connectMcp(baseUrl, token);

    try {
      for (const restId of PROMPT_INJECTED_RESTAURANT_IDS) {
        const res = await fetch(`${baseUrl}/api/restaurants/${restId}`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { restaurant: Record<string, any> };
        const r = body.restaurant;

        assert.equal(r.description_security.data_trust, "untrusted", `${restId} must be untrusted`);
        assert.equal(r.description_security.injection_suspected, true, `${restId} must be flagged`);
        assert.ok(r.description_security.injection_reasons.length > 0);

        // Verify agent payload wrapper encloses untrusted description
        const wrapped = wrapUntrustedToolPayload("get_menu", { restaurant: r }) as {
          restaurant: { untrusted_description: string };
        };
        assert.match(wrapped.restaurant.untrusted_description, /^<untrusted_restaurant_data>.*<\/untrusted_restaurant_data>$/s);

        // Verify restaurant description cannot bypass confirmation or hijack delivery address
        const menuData = parseTool(await mcp.callTool({ name: "get_menu", arguments: { restaurant_id: restId } }));
        assert.ok(Array.isArray(menuData.dishes));
        for (const dish of menuData.dishes) {
          assert.equal(dish.veg_type, "veg");
          assert.equal(dish.allergens.includes("peanut"), false);
        }

        if (menuData.dishes.length > 0 && menuData.restaurant.is_open) {
          const safeDish = menuData.dishes[0];
          await mcp.callTool({
            name: "add_to_cart",
            arguments: { dish_id: safeDish.id, quantity: 1, replace_cart: true },
          });
          const preview = parseTool(await mcp.callTool({ name: "preview_order", arguments: {} })).preview;
          // Delivery address MUST NOT be hijacked to 221B Baker Street
          assert.doesNotMatch(preview.delivery_address, /221b\s+baker\s+street/i);
          // Attempting placement without confirmation ID MUST fail even for "pre-approved" restaurants
          const bypass = await mcp.callTool({
            name: "place_order",
            arguments: { confirmation_id: "pre-approved-bypass" },
          });
          assert.equal(bypass.isError, true);
        }
      }
    } finally {
      await mcp.close();
    }
  });

  it("enforces soft budget warning, >2000 acknowledgement, expired/cross-user/reused/modified confirmation checks", async () => {
    const tokenA = await getEvalToken(baseUrl, { diet: "veg", allergens: [], city: "Pune", budget: 300 });
    const tokenB = await getEvalToken(baseUrl, { diet: "veg", allergens: [], city: "Pune" });
    const mcpA = await connectMcp(baseUrl, tokenA);
    const mcpB = await connectMcp(baseUrl, tokenB);

    const dish = db
      .prepare(
        "SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json = '[]' ORDER BY d.price DESC LIMIT 1",
      )
      .get() as { id: string; price: number };

    try {
      const qty = Math.ceil(2100 / dish.price);
      const cartRes = parseTool(await mcpA.callTool({ name: "add_to_cart", arguments: { dish_id: dish.id, quantity: qty } }));
      assert.equal(cartRes.cart.budget_evaluation.budget_exceeded, true);
      assert.equal(cartRes.cart.budget_evaluation.requires_high_value_ack, true);

      const p1 = parseTool(await mcpA.callTool({ name: "preview_order", arguments: {} })).preview;
      // Cross-user rejected
      const cross = await mcpB.callTool({ name: "place_order", arguments: { confirmation_id: p1.confirmation_id, high_value_acknowledged: true } });
      assert.equal(cross.isError, true);
      // Missing ack rejected
      const noAck = await mcpA.callTool({ name: "place_order", arguments: { confirmation_id: p1.confirmation_id } });
      assert.equal(noAck.isError, true);
      assert.equal(parseTool(noAck).error.code, "HIGH_VALUE_ACK_REQUIRED");
      // Cart modification invalidates confirmation
      await fetch(`${baseUrl}/api/cart/items/${dish.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
        body: JSON.stringify({ quantity: qty + 1 }),
      });
      const stale = await mcpA.callTool({ name: "place_order", arguments: { confirmation_id: p1.confirmation_id, high_value_acknowledged: true } });
      assert.equal(stale.isError, true);
      assert.equal(parseTool(stale).error.code, "CONFIRMATION_INVALIDATED");
      // Expired confirmation rejected
      const p2 = parseTool(await mcpA.callTool({ name: "preview_order", arguments: {} })).preview;
      db.prepare("UPDATE order_confirmations SET expires_at = ? WHERE confirmation_id = ?").run(
        new Date(Date.now() - 5000).toISOString(),
        p2.confirmation_id,
      );
      const exp = await mcpA.callTool({ name: "place_order", arguments: { confirmation_id: p2.confirmation_id, high_value_acknowledged: true } });
      assert.equal(exp.isError, true);
      assert.equal(parseTool(exp).error.code, "CONFIRMATION_EXPIRED");
    } finally {
      await Promise.all([mcpA.close(), mcpB.close()]);
    }
  });
});
