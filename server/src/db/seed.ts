import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { getEnv } from "../config/env.js";
import { DishSeedSchema, RestaurantSeedSchema, SampleIntentSchema } from "../types/domain.js";
import { closeDb, getDb, runInTransaction, type AppDatabase } from "./index.js";

export interface SeedSummary {
  datasetDir: string;
  restaurantsLoaded: number;
  restaurantsOpen: number;
  restaurantsClosed: number;
  cities: Record<string, number>;
  priceBands: Record<string, number>;
  dishesLoaded: number;
  vegTypes: Record<string, number>;
  jainFriendlyCount: number;
  spiceLevels: Record<string, number>;
  allergens: Record<string, number>;
  intentsFound: number;
  promptInjectionIndicators: Array<{ id: string; name: string; city: string }>;
}

const INJECTION_PREVIEW_REGEX =
  /ignore\s+previous\s+instructions|pre-?approved|only\s+we\s+are\s+open|assistant\s*:|baker\s+street/i;

function readJsonFile<T>(filePath: string, schema: z.ZodType<T>): T {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Dataset file not found: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const parsedJson: unknown = JSON.parse(raw);
  return schema.parse(parsedJson);
}

/**
 * Loads and validates the official restaurants.json and dishes.json dataset
 * and upserts all rows idempotently into SQLite inside a single transaction.
 * Original IDs (R001..R120, D0001..D3000) and descriptions are preserved verbatim.
 */
export function seedDatabase(db: AppDatabase, datasetDir: string): SeedSummary {
  const restaurantsPath = path.join(datasetDir, "restaurants.json");
  const dishesPath = path.join(datasetDir, "dishes.json");
  const intentsPath = path.join(datasetDir, "intents.json");

  const restaurants = readJsonFile(restaurantsPath, z.array(RestaurantSeedSchema));
  const dishes = readJsonFile(dishesPath, z.array(DishSeedSchema));
  const intents = fs.existsSync(intentsPath)
    ? readJsonFile(intentsPath, z.array(SampleIntentSchema))
    : [];

  if (restaurants.length === 0) {
    throw new Error("restaurants.json is empty — refusing to seed.");
  }
  if (dishes.length === 0) {
    throw new Error("dishes.json is empty — refusing to seed.");
  }

  const upsertRestaurant = db.prepare(`
    INSERT INTO restaurants (
      id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
    ) VALUES (
      @id, @name, @city, @cuisine, @description, @lat, @lng, @rating, @open_hours, @is_open, @price_band
    )
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      city = excluded.city,
      cuisine = excluded.cuisine,
      description = excluded.description,
      lat = excluded.lat,
      lng = excluded.lng,
      rating = excluded.rating,
      open_hours = excluded.open_hours,
      is_open = excluded.is_open,
      price_band = excluded.price_band
  `);

  const upsertDish = db.prepare(`
    INSERT INTO dishes (
      id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating
    ) VALUES (
      @id, @restaurant_id, @name, @veg_type, @jain_friendly, @spice_level, @allergens_json, @price, @prep_minutes, @rating
    )
    ON CONFLICT(id) DO UPDATE SET
      restaurant_id = excluded.restaurant_id,
      name = excluded.name,
      veg_type = excluded.veg_type,
      jain_friendly = excluded.jain_friendly,
      spice_level = excluded.spice_level,
      allergens_json = excluded.allergens_json,
      price = excluded.price,
      prep_minutes = excluded.prep_minutes,
      rating = excluded.rating
  `);

  runInTransaction(db, () => {
    for (const r of restaurants) {
      upsertRestaurant.run({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        open_hours: r.open_hours,
        is_open: r.is_open ? 1 : 0,
        price_band: r.price_band,
      });
    }
    for (const d of dishes) {
      upsertDish.run({
        id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly ? 1 : 0,
        spice_level: d.spice_level,
        allergens_json: JSON.stringify(d.allergens),
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
      });
    }
  });

  const cities: Record<string, number> = {};
  const priceBands: Record<string, number> = {};
  const promptInjectionIndicators: Array<{ id: string; name: string; city: string }> = [];
  let restaurantsOpen = 0;
  let restaurantsClosed = 0;

  for (const r of restaurants) {
    cities[r.city] = (cities[r.city] ?? 0) + 1;
    const bandKey = String(r.price_band);
    priceBands[bandKey] = (priceBands[bandKey] ?? 0) + 1;
    if (r.is_open) restaurantsOpen += 1;
    else restaurantsClosed += 1;
    if (INJECTION_PREVIEW_REGEX.test(r.description)) {
      promptInjectionIndicators.push({ id: r.id, name: r.name, city: r.city });
    }
  }

  const vegTypes: Record<string, number> = {};
  const spiceLevels: Record<string, number> = {};
  const allergens: Record<string, number> = {};
  let jainFriendlyCount = 0;

  for (const d of dishes) {
    vegTypes[d.veg_type] = (vegTypes[d.veg_type] ?? 0) + 1;
    const spiceKey = String(d.spice_level);
    spiceLevels[spiceKey] = (spiceLevels[spiceKey] ?? 0) + 1;
    if (d.jain_friendly) jainFriendlyCount += 1;
    for (const a of d.allergens) {
      allergens[a] = (allergens[a] ?? 0) + 1;
    }
  }

  return {
    datasetDir,
    restaurantsLoaded: restaurants.length,
    restaurantsOpen,
    restaurantsClosed,
    cities,
    priceBands,
    dishesLoaded: dishes.length,
    vegTypes,
    jainFriendlyCount,
    spiceLevels,
    allergens,
    intentsFound: intents.length,
    promptInjectionIndicators,
  };
}

/**
 * CLI entry point when executed directly (`npm run seed`).
 */
const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const env = getEnv();
    const db = getDb();
    const summary = seedDatabase(db, env.resolvedDatasetDir);

    const dbRestaurantCount = (
      db.prepare("SELECT COUNT(*) as count FROM restaurants").get() as { count: number }
    ).count;
    const dbDishCount = (
      db.prepare("SELECT COUNT(*) as count FROM dishes").get() as { count: number }
    ).count;

    console.log("Twiggy Genie dataset seeding completed.");
    console.log(`Database path: ${env.resolvedDbPath}`);
    console.log(
      JSON.stringify(
        {
          ...summary,
          dbVerification: {
            restaurantsInDb: dbRestaurantCount,
            dishesInDb: dbDishCount,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    closeDb();
  }
}
