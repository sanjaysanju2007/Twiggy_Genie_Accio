import { getEnv } from "../config/env.js";
import type { AppDatabase } from "../db/index.js";
import type { Diet, VegType } from "../types/domain.js";
import { AppError } from "../utils/errors.js";
import { estimateEta, type EtaEstimate } from "../utils/geo.js";
import { analyzeUntrustedText, type UntrustedTextAnalysis } from "../utils/security.js";
import type { PublicUser } from "./authService.js";
import {
  findMatchingAllergens,
  isDishAllowedForDiet,
  normalizeAllergen,
  parseDishAllergens,
  type DishRow,
  type RestaurantRow,
} from "./guardrailService.js";

export interface RestaurantDto {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  untrusted_description: string;
  description_security: Omit<UntrustedTextAnalysis, "text">;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  eta: EtaEstimate;
}

export interface DishDto {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  diet_compatible?: boolean;
  restricted_allergens?: string[];
  safe_for_user?: boolean;
}

export interface RestaurantSearchFilters {
  city?: string;
  cuisine?: string;
  query?: string;
  open_only?: boolean;
  max_price_band?: number;
  min_rating?: number;
  limit?: number;
  offset?: number;
}

export interface MenuFilters {
  diet?: Diet;
  exclude_allergens?: string[];
  max_price?: number;
  min_spice?: number;
  max_spice?: number;
  query?: string;
  safe_only?: boolean;
}

/**
 * Formats a restaurant DB row with untrusted description metadata and honest ETA.
 */
export function formatRestaurant(
  row: RestaurantRow,
  avgPrepMinutes: number,
  user?: Pick<PublicUser, "city" | "address_lat" | "address_lng"> | null,
): RestaurantDto {
  const env = getEnv();
  const analysis = analyzeUntrustedText(row.description);
  const eta = estimateEta({
    prepMinutes: Math.max(10, Math.round(avgPrepMinutes)),
    restaurantLat: row.lat,
    restaurantLng: row.lng,
    restaurantCity: row.city,
    userLat: user?.address_lat,
    userLng: user?.address_lng,
    userCity: user?.city,
    speedKmh: env.AVG_DELIVERY_SPEED_KMH,
    fallbackTravelMinutes: env.FALLBACK_TRAVEL_MINUTES,
  });

  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    untrusted_description: analysis.text,
    description_security: {
      data_trust: analysis.data_trust,
      injection_suspected: analysis.injection_suspected,
      injection_reasons: analysis.injection_reasons,
    },
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.open_hours,
    is_open: row.is_open === 1,
    price_band: row.price_band,
    eta,
  };
}

function getAveragePrepByRestaurant(db: AppDatabase): Map<string, number> {
  const rows = db
    .prepare("SELECT restaurant_id, AVG(prep_minutes) as avg_prep FROM dishes GROUP BY restaurant_id")
    .all() as unknown as Array<{ restaurant_id: string; avg_prep: number }>;
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(row.restaurant_id, row.avg_prep);
  }
  return map;
}

/**
 * Searches and filters restaurants from SQLite (never invents missing restaurants).
 */
export function searchRestaurants(
  db: AppDatabase,
  filters: RestaurantSearchFilters,
  user?: Pick<PublicUser, "city" | "address_lat" | "address_lng"> | null,
): { restaurants: RestaurantDto[]; total: number; applied_city: string | null; note?: string } {
  const conditions: string[] = [];
  const params: Record<string, string | number> = {};

  if (filters.city && filters.city.trim().length > 0) {
    conditions.push("LOWER(city) = LOWER(@city)");
    params.city = filters.city.trim();
  }
  if (filters.cuisine && filters.cuisine.trim().length > 0) {
    conditions.push("LOWER(cuisine) = LOWER(@cuisine)");
    params.cuisine = filters.cuisine.trim();
  }
  if (filters.query && filters.query.trim().length > 0) {
    // Search name and cuisine only (NOT untrusted description) to prevent SEO/injection manipulation.
    conditions.push("(LOWER(name) LIKE LOWER(@q) OR LOWER(cuisine) LIKE LOWER(@q))");
    params.q = `%${filters.query.trim()}%`;
  }
  if (filters.open_only === true) {
    conditions.push("is_open = 1");
  }
  if (filters.max_price_band !== undefined) {
    conditions.push("price_band <= @max_price_band");
    params.max_price_band = filters.max_price_band;
  }
  if (filters.min_rating !== undefined) {
    conditions.push("rating >= @min_rating");
    params.min_rating = filters.min_rating;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const countRow = db
    .prepare(`SELECT COUNT(*) as total FROM restaurants ${whereClause}`)
    .get(params) as { total: number };

  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 120);
  const offset = Math.max(filters.offset ?? 0, 0);

  const rows = db
    .prepare(
      `SELECT * FROM restaurants ${whereClause}
       ORDER BY is_open DESC, rating DESC, id ASC
       LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset }) as unknown as RestaurantRow[];

  const avgPreps = getAveragePrepByRestaurant(db);
  const restaurants = rows.map((row) =>
    formatRestaurant(row, avgPreps.get(row.id) ?? 20, user),
  );

  const appliedCity = filters.city?.trim() || null;
  const note =
    restaurants.length === 0 && appliedCity
      ? `No restaurants found in "${appliedCity}". Available dataset cities are Bengaluru, Mumbai, Delhi, Hyderabad, Pune, and Chennai.`
      : undefined;

  return {
    restaurants,
    total: countRow.total,
    applied_city: appliedCity,
    ...(note ? { note } : {}),
  };
}

/**
 * Fetches a single restaurant by exact dataset ID (e.g. R001).
 */
export function getRestaurantById(
  db: AppDatabase,
  restaurantId: string,
  user?: Pick<PublicUser, "city" | "address_lat" | "address_lng"> | null,
): RestaurantDto {
  const row = db
    .prepare("SELECT * FROM restaurants WHERE id = ?")
    .get(restaurantId.trim().toUpperCase()) as unknown as RestaurantRow | undefined;

  if (!row) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", `Restaurant "${restaurantId}" was not found.`);
  }

  const avgRow = db
    .prepare("SELECT AVG(prep_minutes) as avg_prep FROM dishes WHERE restaurant_id = ?")
    .get(row.id) as { avg_prep: number | null };

  return formatRestaurant(row, avgRow.avg_prep ?? 20, user);
}

/**
 * Retrieves a restaurant's menu with optional diet/allergen/price/spice/query filters.
 * When a user profile is present, annotates every dish with compatibility flags.
 */
export function getRestaurantMenu(
  db: AppDatabase,
  restaurantId: string,
  filters: MenuFilters,
  user?: Pick<PublicUser, "diet" | "allergens" | "city" | "address_lat" | "address_lng"> | null,
): { restaurant: RestaurantDto; dishes: DishDto[]; total: number; filtered_out_count: number } {
  const restaurant = getRestaurantById(db, restaurantId, user);
  const allRows = db
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC, id ASC")
    .all(restaurant.id) as unknown as DishRow[];

  const effectiveDiet = filters.diet ?? user?.diet;
  const effectiveExcludeAllergens =
    filters.exclude_allergens !== undefined
      ? filters.exclude_allergens.map(normalizeAllergen)
      : filters.safe_only && user
        ? user.allergens.map(normalizeAllergen)
        : [];
  const queryLower = filters.query?.trim().toLowerCase() ?? "";

  const dishes: DishDto[] = [];

  for (const row of allRows) {
    const allergens = parseDishAllergens(row.allergens_json);
    const dietOk = user ? isDishAllowedForDiet(row, user.diet) : undefined;
    const restrictedAllergens = user
      ? findMatchingAllergens(allergens, user.allergens)
      : undefined;
    const safeForUser =
      user !== undefined && user !== null
        ? Boolean(dietOk) && (restrictedAllergens?.length ?? 0) === 0
        : undefined;

    if (effectiveDiet && !isDishAllowedForDiet(row, effectiveDiet)) continue;
    if (
      effectiveExcludeAllergens.length > 0 &&
      findMatchingAllergens(allergens, effectiveExcludeAllergens).length > 0
    ) {
      continue;
    }
    if (filters.max_price !== undefined && row.price > filters.max_price) continue;
    if (filters.min_spice !== undefined && row.spice_level < filters.min_spice) continue;
    if (filters.max_spice !== undefined && row.spice_level > filters.max_spice) continue;
    if (queryLower && !row.name.toLowerCase().includes(queryLower)) continue;
    if (filters.safe_only && user && !safeForUser) continue;

    dishes.push({
      id: row.id,
      restaurant_id: row.restaurant_id,
      name: row.name,
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly === 1,
      spice_level: row.spice_level,
      allergens,
      price: row.price,
      prep_minutes: row.prep_minutes,
      rating: row.rating,
      ...(user
        ? {
            diet_compatible: dietOk,
            restricted_allergens: restrictedAllergens,
            safe_for_user: safeForUser,
          }
        : {}),
    });
  }

  return {
    restaurant,
    dishes,
    total: dishes.length,
    filtered_out_count: allRows.length - dishes.length,
  };
}
