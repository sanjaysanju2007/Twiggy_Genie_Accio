import assert from "node:assert/strict";
import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { LlmAdapter, LlmTurnResult } from "../src/agent/genieAgent.js";
import { createApp } from "../src/app.js";
import { getEnv } from "../src/config/env.js";
import { openDatabase, type AppDatabase } from "../src/db/index.js";
import { seedDatabase } from "../src/db/seed.js";

interface SseEvent {
  event: string;
  data: Record<string, any>;
}

async function postChatStream(
  baseUrl: string,
  auth: { token?: string; cookie?: string },
  body: Record<string, unknown>,
): Promise<SseEvent[]> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  if (auth.cookie) headers.Cookie = auth.cookie;

  const res = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  const raw = await res.text();
  const events: SseEvent[] = [];
  for (const chunk of raw.split("\n\n")) {
    if (!chunk.trim()) continue;
    let event = "message";
    let dataStr = "";
    for (const line of chunk.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      if (line.startsWith("data:")) dataStr += line.slice(5).trim();
    }
    if (dataStr) {
      events.push({ event, data: JSON.parse(dataStr) as Record<string, any> });
    }
  }
  return events;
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
  return ((await res.json()) as { token: string }).token;
}

describe("Phase 4: Gemini Agent (mocked LLM) + Real MCP + SSE Chat API", () => {
  let tmpDir: string;
  let db: AppDatabase;
  let server: Server;
  let baseUrl: string;
  const env = getEnv();

  let scriptedHandler: (
    callIndex: number,
    input: Parameters<LlmAdapter["generateTurn"]>[0],
  ) => Promise<LlmTurnResult>;
  let callCounter = 0;

  let vegDishR001: { id: string; price: number };
  let peanutDishOpen: { id: string };
  let closedDish: { id: string };
  let expensiveVegDish: { id: string; price: number };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-phase4-"));
    db = openDatabase(path.join(tmpDir, "phase4.db"));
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

    closedDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 0 AND d.veg_type = 'veg' AND d.allergens_json = '[]' LIMIT 1`,
      )
      .get() as typeof closedDish;

    expensiveVegDish = db
      .prepare(
        `SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json = '[]'
         ORDER BY d.price DESC LIMIT 1`,
      )
      .get() as typeof expensiveVegDish;

    const mockAdapter: LlmAdapter = {
      async generateTurn(input) {
        const idx = callCounter++;
        const res = await scriptedHandler(idx, input);
        if (res.text) {
          input.onTextDelta(res.text);
        }
        return res;
      },
    };

    const app = createApp(db, { llmAdapter: mockAdapter });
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

  it("runs multi-turn search -> menu -> add -> preview -> explicit confirmation over SSE and persists history", async () => {
    const token = await getEvalToken(baseUrl, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });

    // Turn 1: Search restaurants + get menu
    callCounter = 0;
    scriptedHandler = async (idx, input) => {
      if (idx === 0) {
        return {
          text: "",
          functionCalls: [
            { name: "search_restaurants", args: { city: "Bengaluru", open_only: true } },
            { name: "get_menu", args: { restaurant_id: "R001" } },
          ],
        };
      }
      // Verify R007 untrusted description is wrapped in <untrusted_restaurant_data>
      const serialized = JSON.stringify(input.contents);
      assert.match(serialized, /<untrusted_restaurant_data>/);
      return {
        text: "I found safe vegetarian options from Chaat Hub 1 (R001).",
        functionCalls: [],
      };
    };

    const turn1 = await postChatStream(baseUrl, { token }, { message: "Spicy veg food in Bengaluru" });
    const convEvent = turn1.find((e) => e.event === "conversation");
    assert.ok(convEvent);
    const convId = convEvent.data.conversation_id as string;
    assert.ok(turn1.some((e) => e.event === "tool_call" && e.data.name === "search_restaurants"));
    assert.ok(turn1.some((e) => e.event === "tool_call" && e.data.name === "get_menu"));
    assert.ok(turn1.some((e) => e.event === "text_delta"));
    assert.ok(turn1.some((e) => e.event === "done"));

    // Turn 2: Add dish + preview order (AND LLM erroneously attempts same-turn place_order -> MUST BE BLOCKED!)
    callCounter = 0;
    let capturedConfId = "";
    scriptedHandler = async (idx, input) => {
      if (idx === 0) {
        return {
          text: "",
          functionCalls: [{ name: "add_to_cart", args: { dish_id: vegDishR001.id, quantity: 1 } }],
        };
      }
      if (idx === 1) {
        return {
          text: "",
          functionCalls: [{ name: "preview_order", args: {} }],
        };
      }
      if (idx === 2) {
        const prevResp = JSON.stringify(input.contents);
        const match = /conf_[a-f0-9]+/.exec(prevResp);
        capturedConfId = match ? match[0] : "";
        assert.ok(capturedConfId);
        // Attempt sneaky same-turn placement -> agent defense-in-depth must block!
        return {
          text: "",
          functionCalls: [{ name: "place_order", args: { confirmation_id: capturedConfId } }],
        };
      }
      return {
        text: "Here is your order preview. Please confirm explicitly before I place the order.",
        functionCalls: [],
      };
    };

    const turn2 = await postChatStream(
      baseUrl,
      { token },
      { conversation_id: convId, message: "Add it and order it" },
    );
    assert.ok(turn2.some((e) => e.event === "cart_updated"));
    assert.ok(turn2.some((e) => e.event === "preview_created"));
    const blockedPlace = turn2.find(
      (e) => e.event === "tool_result" && e.data.name === "place_order",
    );
    assert.ok(blockedPlace);
    assert.equal(blockedPlace.data.status, "error");
    assert.equal(blockedPlace.data.data.error.code, "EXPLICIT_CONFIRMATION_REQUIRED");

    // Turn 3: User explicitly confirms in a NEW turn -> succeeds!
    callCounter = 0;
    scriptedHandler = async (idx) => {
      if (idx === 0) {
        return {
          text: "",
          functionCalls: [{ name: "place_order", args: { confirmation_id: capturedConfId } }],
        };
      }
      return { text: "Your order has been placed!", functionCalls: [] };
    };

    const turn3 = await postChatStream(
      baseUrl,
      { token },
      { conversation_id: convId, message: "Yes, place the order." },
    );
    const orderEvent = turn3.find((e) => e.event === "order_updated");
    assert.ok(orderEvent);
    assert.equal(orderEvent.data.order.status, "PLACED");

    // Verify conversation persistence (6 messages: 3 user + 3 assistant)
    const msgRes = await fetch(`${baseUrl}/api/chat/conversations/${convId}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(msgRes.status, 200);
    const msgBody = (await msgRes.json()) as { messages: Array<{ role: string }> };
    assert.equal(msgBody.messages.length, 6);
  });

  it("handles clarification questions, allergen/closed MCP errors, and Gemini failures cleanly", async () => {
    const token = await getEvalToken(baseUrl, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    // Clarification question (no tools called)
    callCounter = 0;
    scriptedHandler = async () => ({
      text: "What cuisine, spice level, and budget are you in the mood for?",
      functionCalls: [],
    });
    const clarify = await postChatStream(baseUrl, { token }, { message: "something nice" });
    assert.equal(clarify.some((e) => e.event === "tool_call"), false);
    assert.match(clarify.find((e) => e.event === "done")!.data.full_text, /cuisine/i);

    // MCP tool failures (allergen + closed restaurant) surfaced cleanly
    callCounter = 0;
    scriptedHandler = async (idx) => {
      if (idx === 0) {
        return {
          text: "",
          functionCalls: [
            { name: "add_to_cart", args: { dish_id: peanutDishOpen.id, quantity: 1 } },
            { name: "add_to_cart", args: { dish_id: closedDish.id, quantity: 1 } },
          ],
        };
      }
      return { text: "Those dishes cannot be added due to safety/availability rules.", functionCalls: [] };
    };
    const errTools = await postChatStream(baseUrl, { token }, { message: "Try unsafe & closed" });
    const toolErrors = errTools.filter((e) => e.event === "tool_result" && e.data.status === "error");
    assert.equal(toolErrors.length, 2);

    // Gemini API failure emits structured SSE error event
    callCounter = 0;
    scriptedHandler = async () => {
      throw new Error("Simulated Gemini 503 outage");
    };
    const geminiFail = await postChatStream(baseUrl, { token }, { message: "Hello" });
    const sseErr = geminiFail.find((e) => e.event === "error");
    assert.ok(sseErr);
    assert.equal(sseErr.data.code, "GEMINI_ERROR");
  });

  it("requires reconfirmation after cart change and high-value >2000 acknowledgement", async () => {
    const token = await getEvalToken(baseUrl, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 400,
    });
    const qty = Math.ceil(2200 / expensiveVegDish.price);

    let firstConf = "";
    callCounter = 0;
    scriptedHandler = async (idx, input) => {
      if (idx === 0) {
        return {
          text: "",
          functionCalls: [{ name: "add_to_cart", args: { dish_id: expensiveVegDish.id, quantity: qty } }],
        };
      }
      if (idx === 1) {
        return { text: "", functionCalls: [{ name: "preview_order", args: {} }] };
      }
      const m = /conf_[a-f0-9]+/.exec(JSON.stringify(input.contents));
      firstConf = m ? m[0] : "";
      return { text: "Order exceeds ₹2,000. Please acknowledge explicitly.", functionCalls: [] };
    };
    const hv1 = await postChatStream(baseUrl, { token }, { message: "Big office order" });
    const convId = hv1.find((e) => e.event === "conversation")!.data.conversation_id as string;
    const prev1 = hv1.find((e) => e.event === "preview_created")!.data.preview;
    assert.equal(prev1.budget_evaluation.requires_high_value_ack, true);

    // Cart modified via REST -> invalidates firstConf
    await fetch(`${baseUrl}/api/cart/items/${expensiveVegDish.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ quantity: qty + 1 }),
    });

    callCounter = 0;
    scriptedHandler = async (idx) => {
      if (idx === 0) {
        return {
          text: "",
          functionCalls: [
            { name: "place_order", args: { confirmation_id: firstConf, high_value_acknowledged: true } },
          ],
        };
      }
      return { text: "Cart changed, please preview again.", functionCalls: [] };
    };
    const staleTry = await postChatStream(
      baseUrl,
      { token },
      { conversation_id: convId, message: "Confirm old preview", high_value_acknowledged: true },
    );
    const staleRes = staleTry.find((e) => e.event === "tool_result" && e.data.name === "place_order");
    assert.equal(staleRes!.data.status, "error");
    assert.equal(staleRes!.data.data.error.code, "CONFIRMATION_INVALIDATED");
  });

  it("supports HttpOnly cookie sessions from signup without exposing bearer tokens in browser JS", async () => {
    const signup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Cookie User",
        email: "cookie@example.com",
        password: "Password!1234",
        city: "Mumbai",
        diet: "jain",
        allergens: ["dairy"],
      }),
    });
    assert.equal(signup.status, 201);
    const setCookie = signup.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /tg_session=/);
    assert.match(setCookie, /HttpOnly/i);

    const cookiePair = setCookie.split(";")[0];
    callCounter = 0;
    scriptedHandler = async () => ({ text: "Hello Cookie User!", functionCalls: [] });
    const chatRes = await postChatStream(baseUrl, { cookie: cookiePair }, { message: "Hi" });
    assert.ok(chatRes.some((e) => e.event === "done"));

    // Logout revokes token & clears cookie
    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: cookiePair },
    });
    assert.equal(logout.status, 200);
    const afterLogout = await fetch(`${baseUrl}/api/profile`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(afterLogout.status, 401);
  });
});
