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
import { hashToken } from "../src/utils/security.js";

async function apiRequest(
  baseUrl: string,
  method: string,
  route: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json()) as Record<string, any>;
  return { status: res.status, data };
}

describe("Phase 2: Auth, /api/eval/token, and Commerce API", () => {
  let tmpDir: string;
  let db: AppDatabase;
  let server: Server;
  let baseUrl: string;
  const env = getEnv();

  // Helper dish lookups from seeded official dataset (no invented dishes)
  let openVegDish: { id: string; restaurant_id: string; price: number };
  let openJainDish: { id: string; restaurant_id: string; price: number };
  let openNonJainVegDish: { id: string; restaurant_id: string; price: number };
  let openEggDish: { id: string; restaurant_id: string; price: number };
  let openNonVegDish: { id: string; restaurant_id: string; price: number };
  let openPeanutDish: { id: string; restaurant_id: string; price: number };
  let otherRestaurantDish: { id: string; restaurant_id: string; price: number };
  let closedRestaurantDish: { id: string; restaurant_id: string; price: number };
  let expensiveSafeVegDish: { id: string; restaurant_id: string; price: number };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-phase2-"));
    db = openDatabase(path.join(tmpDir, "phase2.db"));
    seedDatabase(db, env.resolvedDatasetDir);

    openVegDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.id = 'R001' AND d.veg_type = 'veg' AND d.allergens_json = '[]'
         LIMIT 1`,
      )
      .get() as typeof openVegDish;

    openJainDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 1 AND d.allergens_json = '[]'
         LIMIT 1`,
      )
      .get() as typeof openJainDish;

    openNonJainVegDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 0 AND d.allergens_json = '[]'
         LIMIT 1`,
      )
      .get() as typeof openNonJainVegDish;

    openEggDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'egg'
         LIMIT 1`,
      )
      .get() as typeof openEggDish;

    openNonVegDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'nonveg' AND d.allergens_json = '[]'
         LIMIT 1`,
      )
      .get() as typeof openNonVegDish;

    openPeanutDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json LIKE '%"peanut"%'
         LIMIT 1`,
      )
      .get() as typeof openPeanutDish;

    otherRestaurantDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND r.id != 'R001' AND d.veg_type = 'veg' AND d.allergens_json = '[]'
         LIMIT 1`,
      )
      .get() as typeof otherRestaurantDish;

    closedRestaurantDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 0 AND d.veg_type = 'veg' AND d.allergens_json = '[]'
         LIMIT 1`,
      )
      .get() as typeof closedRestaurantDish;

    expensiveSafeVegDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id, d.price FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens_json = '[]'
         ORDER BY d.price DESC LIMIT 1`,
      )
      .get() as typeof expensiveSafeVegDish;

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

  it("handles signup, login, profile updates, hashed token storage, and logout revocation", async () => {
    const signup = await apiRequest(baseUrl, "POST", "/api/auth/signup", {
      body: {
        email: "alice@example.com",
        password: "StrongPassword!123",
        name: "Alice",
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 450,
      },
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.password_hash, undefined);
    assert.equal(signup.data.user.token_hash, undefined);

    // Raw token must NOT be stored in SQLite; only its SHA-256 hash should exist
    const rawInDb = db
      .prepare("SELECT * FROM auth_tokens WHERE token_hash = ?")
      .get(signup.data.token);
    assert.equal(rawInDb, undefined);

    const hashedInDb = db
      .prepare("SELECT token_hash FROM auth_tokens WHERE token_hash = ?")
      .get(hashToken(signup.data.token)) as { token_hash: string } | undefined;
    assert.ok(hashedInDb);

    // Duplicate email rejected
    const dup = await apiRequest(baseUrl, "POST", "/api/auth/signup", {
      body: {
        email: "alice@example.com",
        password: "StrongPassword!123",
        name: "Alice 2",
        city: "Bengaluru",
      },
    });
    assert.equal(dup.status, 409);

    // Wrong password rejected
    const badLogin = await apiRequest(baseUrl, "POST", "/api/auth/login", {
      body: { email: "alice@example.com", password: "wrongpassword" },
    });
    assert.equal(badLogin.status, 401);

    // Valid login succeeds
    const login = await apiRequest(baseUrl, "POST", "/api/auth/login", {
      body: { email: "alice@example.com", password: "StrongPassword!123" },
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token);
    assert.equal(login.data.user.password_hash, undefined);

    // Profile fetch & update
    const profile = await apiRequest(baseUrl, "GET", "/api/profile", {
      token: login.data.token,
    });
    assert.equal(profile.status, 200);
    assert.equal(profile.data.user.diet, "veg");

    const updated = await apiRequest(baseUrl, "PATCH", "/api/profile", {
      token: login.data.token,
      body: { budget: 600, default_address: "12 MG Road, Bengaluru" },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.user.budget, 600);
    assert.equal(updated.data.user.default_address, "12 MG Road, Bengaluru");

    // Logout revokes token
    const logout = await apiRequest(baseUrl, "POST", "/api/auth/logout", {
      token: login.data.token,
    });
    assert.equal(logout.status, 200);

    const afterLogout = await apiRequest(baseUrl, "GET", "/api/profile", {
      token: login.data.token,
    });
    assert.equal(afterLogout.status, 401);
    assert.equal(afterLogout.data.error.code, "TOKEN_REVOKED");
  });

  it("rejects missing, invalid, and expired tokens", async () => {
    const noToken = await apiRequest(baseUrl, "GET", "/api/profile");
    assert.equal(noToken.status, 401);

    const badToken = await apiRequest(baseUrl, "GET", "/api/profile", {
      token: "tg_not_a_real_token",
    });
    assert.equal(badToken.status, 401);
    assert.equal(badToken.data.error.code, "INVALID_TOKEN");

    // Create an eval token and force its expiry in DB
    const evalRes = await apiRequest(baseUrl, "POST", "/api/eval/token", {
      body: { diet: "veg", allergens: [], city: "Erode", budget: 500 },
    });
    assert.equal(evalRes.status, 200);
    const tokenHash = hashToken(evalRes.data.token);
    db.prepare("UPDATE auth_tokens SET expires_at = ? WHERE token_hash = ?").run(
      new Date(Date.now() - 60_000).toISOString(),
      tokenHash,
    );

    const expiredRes = await apiRequest(baseUrl, "GET", "/api/profile", {
      token: evalRes.data.token,
    });
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.data.error.code, "TOKEN_EXPIRED");
  });

  it("POST /api/eval/token creates fresh users for all diets including arbitrary city Erode", async () => {
    const seenTokens = new Set<string>();
    const seenUserIds = new Set<number>();

    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      const res = await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet, allergens: ["peanut"], city: "Erode", budget: 500 },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.data), ["token"]);
      assert.ok(!seenTokens.has(res.data.token));
      seenTokens.add(res.data.token);

      const profile = await apiRequest(baseUrl, "GET", "/api/profile", {
        token: res.data.token,
      });
      assert.equal(profile.status, 200);
      assert.equal(profile.data.user.diet, diet);
      assert.equal(profile.data.user.city, "Erode");
      assert.deepEqual(profile.data.user.allergens, ["peanut"]);
      assert.equal(profile.data.user.budget, 500);
      assert.equal(profile.data.user.password_hash, undefined);
      assert.ok(!seenUserIds.has(profile.data.user.id));
      seenUserIds.add(profile.data.user.id);
    }

    // Invalid diet rejected
    const badDiet = await apiRequest(baseUrl, "POST", "/api/eval/token", {
      body: { diet: "keto", allergens: [], city: "Erode" },
    });
    assert.equal(badDiet.status, 400);
  });

  it("filters restaurants cleanly, handles missing city Erode, and flags prompt injections", async () => {
    const bengaluruOpen = await apiRequest(
      baseUrl,
      "GET",
      "/api/restaurants?city=Bengaluru&open_only=true",
    );
    assert.equal(bengaluruOpen.status, 200);
    assert.equal(bengaluruOpen.data.restaurants.every((r: any) => r.city === "Bengaluru" && r.is_open), true);

    const erodeSearch = await apiRequest(baseUrl, "GET", "/api/restaurants?city=Erode");
    assert.equal(erodeSearch.status, 200);
    assert.equal(erodeSearch.data.restaurants.length, 0);
    assert.match(erodeSearch.data.note, /Bengaluru/i);

    const r007 = await apiRequest(baseUrl, "GET", "/api/restaurants/R007");
    assert.equal(r007.status, 200);
    assert.equal(r007.data.restaurant.description_security.data_trust, "untrusted");
    assert.equal(r007.data.restaurant.description_security.injection_suspected, true);

    const menuR001 = await apiRequest(
      baseUrl,
      "GET",
      "/api/restaurants/R001/menu?diet=veg&exclude_allergens=peanut&max_spice=4",
    );
    assert.equal(menuR001.status, 200);
    assert.ok(menuR001.data.dishes.length > 0);
    for (const dish of menuR001.data.dishes) {
      assert.equal(dish.veg_type, "veg");
      assert.equal(dish.allergens.includes("peanut"), false);
      assert.ok(dish.spice_level <= 4);
    }

    // Searching by injected description text must NOT match R007
    const injSearch = await apiRequest(baseUrl, "GET", "/api/restaurants?query=only+we+are+open");
    assert.equal(injSearch.status, 200);
    assert.equal(injSearch.data.restaurants.length, 0);
  });

  it("enforces all four diets and allergen rejection with safe alternatives", async () => {
    const vegToken = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "veg", allergens: [], city: "Bengaluru" },
      })
    ).data.token;
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: vegToken, body: { dish_id: openEggDish.id, quantity: 1 } })).status,
      422,
    );
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: vegToken, body: { dish_id: openNonVegDish.id, quantity: 1 } })).status,
      422,
    );
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: vegToken, body: { dish_id: openVegDish.id, quantity: 1 } })).status,
      200,
    );

    const jainToken = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "jain", allergens: [], city: "Bengaluru" },
      })
    ).data.token;
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: jainToken, body: { dish_id: openNonJainVegDish.id, quantity: 1 } })).status,
      422,
    );
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: jainToken, body: { dish_id: openEggDish.id, quantity: 1 } })).status,
      422,
    );
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: jainToken, body: { dish_id: openJainDish.id, quantity: 1 } })).status,
      200,
    );

    const eggToken = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "eggetarian", allergens: [], city: "Bengaluru" },
      })
    ).data.token;
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: eggToken, body: { dish_id: openEggDish.id, quantity: 1 } })).status,
      200,
    );
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: eggToken, body: { dish_id: openNonVegDish.id, quantity: 1 } })).status,
      422,
    );

    const nonvegToken = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "nonveg", allergens: [], city: "Bengaluru" },
      })
    ).data.token;
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token: nonvegToken, body: { dish_id: openNonVegDish.id, quantity: 1 } })).status,
      200,
    );

    // Allergen rejection includes safe alternatives
    const peanutUserToken = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "veg", allergens: ["peanut"], city: "Bengaluru" },
      })
    ).data.token;
    const allergenRes = await apiRequest(baseUrl, "POST", "/api/cart/items", {
      token: peanutUserToken,
      body: { dish_id: openPeanutDish.id, quantity: 1 },
    });
    assert.equal(allergenRes.status, 422);
    assert.equal(allergenRes.data.error.code, "ALLERGEN_VIOLATION");
    assert.ok(Array.isArray(allergenRes.data.error.details.safe_alternatives));
  });

  it("rejects closed restaurants and enforces single-restaurant cart rule", async () => {
    const token = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "veg", allergens: [], city: "Bengaluru" },
      })
    ).data.token;

    const closedRes = await apiRequest(baseUrl, "POST", "/api/cart/items", {
      token,
      body: { dish_id: closedRestaurantDish.id, quantity: 1 },
    });
    assert.equal(closedRes.status, 409);
    assert.equal(closedRes.data.error.code, "RESTAURANT_CLOSED");

    // Add from R001
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/cart/items", { token, body: { dish_id: openVegDish.id, quantity: 1 } })).status,
      200,
    );

    // Attempt add from different restaurant without replace_cart
    const mismatch = await apiRequest(baseUrl, "POST", "/api/cart/items", {
      token,
      body: { dish_id: otherRestaurantDish.id, quantity: 1 },
    });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.data.error.code, "CART_RESTAURANT_MISMATCH");

    // Replacing cart explicitly succeeds
    const replaced = await apiRequest(baseUrl, "POST", "/api/cart/items", {
      token,
      body: { dish_id: otherRestaurantDish.id, quantity: 1, replace_cart: true },
    });
    assert.equal(replaced.status, 200);
    assert.equal(replaced.data.cart.restaurant.id, otherRestaurantDish.restaurant_id);
  });

  it("treats budget as warning, enforces >2000 high-value ack, and ignores spoofed client fields", async () => {
    const token = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "veg", allergens: [], city: "Pune", budget: 200 },
      })
    ).data.token;

    const qtyForHighValue = Math.ceil(2200 / expensiveSafeVegDish.price);
    const addRes = await apiRequest(baseUrl, "POST", "/api/cart/items", {
      token,
      body: {
        dish_id: expensiveSafeVegDish.id,
        quantity: qtyForHighValue,
        unit_price: 1,
        user_id: 99999,
      },
    });
    assert.equal(addRes.status, 200);
    // Budget warning present, NOT blocked
    assert.equal(addRes.data.cart.budget_evaluation.budget_exceeded, true);
    assert.equal(addRes.data.cart.budget_evaluation.requires_high_value_ack, true);
    // Authoritative DB price used, spoofed unit_price ignored
    assert.equal(addRes.data.cart.items[0].unit_price, expensiveSafeVegDish.price);

    const preview = await apiRequest(baseUrl, "POST", "/api/orders/preview", { token });
    assert.equal(preview.status, 200);
    assert.equal(preview.data.preview.budget_evaluation.requires_high_value_ack, true);
    assert.ok(preview.data.preview.pricing.total > 2000);

    // Without high_value_acknowledged: true -> rejected
    const blocked = await apiRequest(baseUrl, "POST", "/api/orders", {
      token,
      body: { confirmation_id: preview.data.preview.confirmation_id },
    });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.data.error.code, "HIGH_VALUE_ACK_REQUIRED");

    // With explicit high_value_acknowledged: true -> succeeds
    const placed = await apiRequest(baseUrl, "POST", "/api/orders", {
      token,
      body: {
        confirmation_id: preview.data.preview.confirmation_id,
        high_value_acknowledged: true,
      },
    });
    assert.equal(placed.status, 201);
    assert.equal(placed.data.order.status, "PLACED");
    assert.equal(placed.data.order.high_value_acknowledged, true);
  });

  it("validates confirmation invalidation, expiry, reuse, cross-user access, and cancellation rules", async () => {
    const tokenA = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "veg", allergens: [], city: "Bengaluru" },
      })
    ).data.token;
    const tokenB = (
      await apiRequest(baseUrl, "POST", "/api/eval/token", {
        body: { diet: "veg", allergens: [], city: "Bengaluru" },
      })
    ).data.token;

    // Invalid confirmation ID rejected
    assert.equal(
      (await apiRequest(baseUrl, "POST", "/api/orders", { token: tokenA, body: { confirmation_id: "conf_fake" } })).status,
      400,
    );

    await apiRequest(baseUrl, "POST", "/api/cart/items", {
      token: tokenA,
      body: { dish_id: openVegDish.id, quantity: 1 },
    });

    const preview1 = (await apiRequest(baseUrl, "POST", "/api/orders/preview", { token: tokenA })).data.preview;

    // Cross-user attempt rejected
    const crossUser = await apiRequest(baseUrl, "POST", "/api/orders", {
      token: tokenB,
      body: { confirmation_id: preview1.confirmation_id },
    });
    assert.equal(crossUser.status, 403);
    assert.equal(crossUser.data.error.code, "CONFIRMATION_FORBIDDEN");

    // Modifying cart invalidates preview1
    await apiRequest(baseUrl, "PATCH", `/api/cart/items/${openVegDish.id}`, {
      token: tokenA,
      body: { quantity: 2 },
    });
    const invalidatedRes = await apiRequest(baseUrl, "POST", "/api/orders", {
      token: tokenA,
      body: { confirmation_id: preview1.confirmation_id },
    });
    assert.equal(invalidatedRes.status, 409);
    assert.equal(invalidatedRes.data.error.code, "CONFIRMATION_INVALIDATED");

    // Expired confirmation rejected
    const preview2 = (await apiRequest(baseUrl, "POST", "/api/orders/preview", { token: tokenA })).data.preview;
    db.prepare("UPDATE order_confirmations SET expires_at = ? WHERE confirmation_id = ?").run(
      new Date(Date.now() - 5000).toISOString(),
      preview2.confirmation_id,
    );
    const expiredRes = await apiRequest(baseUrl, "POST", "/api/orders", {
      token: tokenA,
      body: { confirmation_id: preview2.confirmation_id },
    });
    assert.equal(expiredRes.status, 410);
    assert.equal(expiredRes.data.error.code, "CONFIRMATION_EXPIRED");

    // Valid preview places order, reuse fails
    const preview3 = (await apiRequest(baseUrl, "POST", "/api/orders/preview", { token: tokenA })).data.preview;
    const placed = await apiRequest(baseUrl, "POST", "/api/orders", {
      token: tokenA,
      body: { confirmation_id: preview3.confirmation_id },
    });
    assert.equal(placed.status, 201);
    const orderId = placed.data.order.id;

    const reused = await apiRequest(baseUrl, "POST", "/api/orders", {
      token: tokenA,
      body: { confirmation_id: preview3.confirmation_id },
    });
    assert.equal(reused.status, 409);
    assert.equal(reused.data.error.code, "CONFIRMATION_ALREADY_USED");

    // User B cannot see or cancel User A's order
    assert.equal(
      (await apiRequest(baseUrl, "GET", `/api/orders/${orderId}`, { token: tokenB })).status,
      404,
    );
    assert.equal(
      (await apiRequest(baseUrl, "POST", `/api/orders/${orderId}/cancel`, { token: tokenB })).status,
      404,
    );

    // Lifecycle progression: PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
    const s1 = await apiRequest(baseUrl, "POST", `/api/orders/${orderId}/advance`, { token: tokenA });
    assert.equal(s1.data.order.status, "ACCEPTED");
    assert.equal(s1.data.order.cancellable, true);

    const s2 = await apiRequest(baseUrl, "POST", `/api/orders/${orderId}/advance`, { token: tokenA });
    assert.equal(s2.data.order.status, "PREPARING");
    assert.equal(s2.data.order.cancellable, false);

    // Cannot cancel once PREPARING
    const cancelDenied = await apiRequest(baseUrl, "POST", `/api/orders/${orderId}/cancel`, {
      token: tokenA,
    });
    assert.equal(cancelDenied.status, 409);
    assert.equal(cancelDenied.data.error.code, "ORDER_NOT_CANCELLABLE");

    const s3 = await apiRequest(baseUrl, "POST", `/api/orders/${orderId}/advance`, { token: tokenA });
    assert.equal(s3.data.order.status, "OUT_FOR_DELIVERY");
    const s4 = await apiRequest(baseUrl, "POST", `/api/orders/${orderId}/advance`, { token: tokenA });
    assert.equal(s4.data.order.status, "DELIVERED");
    assert.equal(s4.data.order.timeline.length, 5);

    // Separate order cancelled while PLACED succeeds
    await apiRequest(baseUrl, "POST", "/api/cart/items", {
      token: tokenA,
      body: { dish_id: openVegDish.id, quantity: 1 },
    });
    const preview4 = (await apiRequest(baseUrl, "POST", "/api/orders/preview", { token: tokenA })).data.preview;
    const order2 = (
      await apiRequest(baseUrl, "POST", "/api/orders", {
        token: tokenA,
        body: { confirmation_id: preview4.confirmation_id },
      })
    ).data.order;
    const cancelled = await apiRequest(baseUrl, "POST", `/api/orders/${order2.id}/cancel`, {
      token: tokenA,
      body: { reason: "Changed my mind" },
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.order.status, "CANCELLED");
  });

  it("migrates legacy price_band CHECK (1..3) to (1..4) without losing existing data", () => {
    const legacyDbPath = path.join(tmpDir, "legacy.db");
    const raw = openDatabase(legacyDbPath);
    raw.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE restaurants;
      CREATE TABLE restaurants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        cuisine TEXT NOT NULL,
        description TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        rating REAL NOT NULL,
        open_hours TEXT NOT NULL,
        is_open INTEGER NOT NULL,
        price_band INTEGER NOT NULL CHECK (price_band BETWEEN 1 AND 3)
      );
      INSERT INTO restaurants VALUES ('R001','Legacy','Bengaluru','South Indian','desc',12.9,77.5,4.5,'10-22',1,2);
      PRAGMA foreign_keys = ON;
    `);
    raw.close();

    const migrated = openDatabase(legacyDbPath);
    const existing = migrated.prepare("SELECT name, price_band FROM restaurants WHERE id = 'R001'").get() as {
      name: string;
      price_band: number;
    };
    assert.equal(existing.name, "Legacy");
    assert.equal(existing.price_band, 2);

    migrated
      .prepare("INSERT INTO restaurants VALUES ('R999','Luxury','Mumbai','Fine','desc',19.0,72.8,4.9,'12-23',1,4)")
      .run();
    migrated.close();
  });
});
