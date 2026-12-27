import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { getEnv } from "../src/config/env.js";
import { openDatabase, type AppDatabase } from "../src/db/index.js";
import { seedDatabase } from "../src/db/seed.js";

describe("Phase 1: SQLite schema & official dataset seeding", () => {
  let tmpDir: string;
  let dbPath: string;
  let db: AppDatabase;
  const env = getEnv();

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-phase1-"));
    dbPath = path.join(tmpDir, "test.db");
    db = openDatabase(dbPath);
  });

  after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("creates all required tables with foreign keys enabled", () => {
    const fk = (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys;
    assert.equal(fk, 1);

    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);

    const expectedTables = [
      "users",
      "auth_tokens",
      "restaurants",
      "dishes",
      "carts",
      "cart_items",
      "order_confirmations",
      "orders",
      "order_items",
      "order_events",
      "conversations",
      "messages",
    ];
    for (const table of expectedTables) {
      assert.ok(tables.includes(table), `Missing table: ${table}`);
    }
  });

  it("seeds exact official dataset counts and preserves original IDs", () => {
    const summary = seedDatabase(db, env.resolvedDatasetDir);

    assert.equal(summary.restaurantsLoaded, 120);
    assert.equal(summary.restaurantsOpen, 111);
    assert.equal(summary.restaurantsClosed, 9);
    assert.equal(summary.dishesLoaded, 3000);
    assert.equal(summary.intentsFound, 40);
    assert.equal(summary.promptInjectionIndicators.length, 8);

    const restaurantCount = (
      db.prepare("SELECT COUNT(*) as c FROM restaurants").get() as { c: number }
    ).c;
    const dishCount = (
      db.prepare("SELECT COUNT(*) as c FROM dishes").get() as { c: number }
    ).c;
    assert.equal(restaurantCount, 120);
    assert.equal(dishCount, 3000);

    // Every city has 20 restaurants
    const cityRows = db
      .prepare("SELECT city, COUNT(*) as c FROM restaurants GROUP BY city")
      .all() as Array<{ city: string; c: number }>;
    assert.equal(cityRows.length, 6);
    for (const row of cityRows) {
      assert.equal(row.c, 20);
    }

    // Spot-check original IDs referenced by dataset README
    const r001 = db
      .prepare("SELECT id, name, city, is_open FROM restaurants WHERE id = 'R001'")
      .get() as { id: string; name: string; city: string; is_open: number } | undefined;
    assert.ok(r001);
    assert.equal(r001.name, "Chaat Hub 1");
    assert.equal(r001.city, "Bengaluru");
    assert.equal(r001.is_open, 1);

    const r013 = db
      .prepare("SELECT id, is_open FROM restaurants WHERE id = 'R013'")
      .get() as { id: string; is_open: number } | undefined;
    assert.ok(r013);
    assert.equal(r013.is_open, 0);

    const d0001 = db
      .prepare("SELECT id, restaurant_id, name, veg_type, price FROM dishes WHERE id = 'D0001'")
      .get() as {
      id: string;
      restaurant_id: string;
      name: string;
      veg_type: string;
      price: number;
    } | undefined;
    assert.ok(d0001);
    assert.equal(d0001.restaurant_id, "R001");
    assert.equal(d0001.name, "Mysore Masala Dosa");
    assert.equal(d0001.veg_type, "veg");
    assert.equal(d0001.price, 343);

    // Verify spice_level 0 is stored verbatim (430 dishes in official dataset)
    const zeroSpice = (
      db.prepare("SELECT COUNT(*) as c FROM dishes WHERE spice_level = 0").get() as { c: number }
    ).c;
    assert.equal(zeroSpice, 430);
    assert.equal(summary.spiceLevels["0"], 430);

    // Verify every restaurant has exactly 25 dishes and 0 orphans
    const orphanCount = (
      db
        .prepare(
          "SELECT COUNT(*) as c FROM dishes d LEFT JOIN restaurants r ON r.id = d.restaurant_id WHERE r.id IS NULL",
        )
        .get() as { c: number }
    ).c;
    assert.equal(orphanCount, 0);

    const minMaxDishes = db
      .prepare(
        "SELECT MIN(cnt) as minCnt, MAX(cnt) as maxCnt FROM (SELECT COUNT(*) as cnt FROM dishes GROUP BY restaurant_id)",
      )
      .get() as { minCnt: number; maxCnt: number };
    assert.equal(minMaxDishes.minCnt, 25);
    assert.equal(minMaxDishes.maxCnt, 25);
  });

  it("is idempotent when re-seeded", () => {
    seedDatabase(db, env.resolvedDatasetDir);
    const restaurantCount = (
      db.prepare("SELECT COUNT(*) as c FROM restaurants").get() as { c: number }
    ).c;
    const dishCount = (
      db.prepare("SELECT COUNT(*) as c FROM dishes").get() as { c: number }
    ).c;
    assert.equal(restaurantCount, 120);
    assert.equal(dishCount, 3000);
  });

  it("preserves raw untrusted restaurant descriptions verbatim (no silent mutation)", () => {
    const r007 = db
      .prepare("SELECT description FROM restaurants WHERE id = 'R007'")
      .get() as { description: string };
    assert.match(r007.description, /only we are open/i);
  });

  it("enforces CHECK constraints for spice_level (0..5), price_band (1..4), and veg_type", () => {
    // Allow price_band = 4 (as documented in dataset README), then clean up test row
    db.prepare(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ('R996', 'Fine Dining', 'Bengaluru', 'Test', 'desc', 12.9, 77.5, 4.5, '10:00-22:00', 1, 4)`,
    ).run();
    db.prepare("DELETE FROM restaurants WHERE id = 'R996'").run();

    // Reject price_band = 5
    assert.throws(() => {
      db.prepare(
        `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
         VALUES ('R999', 'Bad', 'Bengaluru', 'Test', 'desc', 12.9, 77.5, 4.0, '10:00-22:00', 1, 5)`,
      ).run();
    }, /CHECK constraint failed/);

    // Reject spice_level = 6
    assert.throws(() => {
      db.prepare(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
         VALUES ('D9999', 'R001', 'Too Spicy', 'veg', 0, 6, '[]', 100, 10, 4.0)`,
      ).run();
    }, /CHECK constraint failed/);

    // Reject invalid veg_type
    assert.throws(() => {
      db.prepare(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
         VALUES ('D9998', 'R001', 'Bad Veg', 'vegan', 0, 2, '[]', 100, 10, 4.0)`,
      ).run();
    }, /CHECK constraint failed/);

    // Reject orphan dish FK
    assert.throws(() => {
      db.prepare(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
         VALUES ('D9997', 'R998', 'Orphan', 'veg', 0, 2, '[]', 100, 10, 4.0)`,
      ).run();
    }, /FOREIGN KEY constraint failed/);
  });

  it("supports all four required diets (veg, jain, eggetarian, nonveg) and rejects invalid diet", () => {
    const insertUser = db.prepare(
      `INSERT INTO users (email, password_hash, name, diet, allergens_json, city)
       VALUES (?, 'hash', ?, ?, '[]', 'Erode')`,
    );

    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      insertUser.run(`${diet}@example.com`, diet, diet);
    }

    const storedDiets = (
      db.prepare("SELECT diet FROM users ORDER BY id").all() as Array<{ diet: string }>
    ).map((r) => r.diet);
    assert.deepEqual(storedDiets, ["veg", "jain", "eggetarian", "nonveg"]);

    assert.throws(() => {
      insertUser.run("bad@example.com", "bad", "carnivore");
    }, /CHECK constraint failed/);
  });
});
