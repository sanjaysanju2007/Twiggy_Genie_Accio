import { getEnv } from "../config/env.js";
import type { AppDatabase } from "../db/index.js";
import type { Diet, VegType } from "../types/domain.js";
import { AppError } from "../utils/errors.js";
import { roundMoney } from "../utils/security.js";
import type { PublicUser } from "./authService.js";

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

export interface PricingBreakdown {
  subtotal: number;
  delivery_fee: number;
  free_delivery_threshold: number;
  tax_rate: number;
  tax: number;
  total: number;
}

export interface BudgetAndRiskEvaluation {
  budget: number | null;
  budget_exceeded: boolean;
  budget_delta: number;
  requires_high_value_ack: boolean;
  high_value_threshold: number;
  warnings: string[];
}

export function normalizeAllergen(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "_");
}

export function parseDishAllergens(rawJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((item) => normalizeAllergen(String(item))).filter(Boolean))];
  } catch {
    return [];
  }
}

/**
 * Enforces the four supported diet rules:
 * - veg: only veg dishes (no egg, no nonveg)
 * - jain: only veg + jain_friendly dishes
 * - eggetarian: veg and egg dishes (no nonveg)
 * - nonveg: all dishes allowed
 */
export function isDishAllowedForDiet(
  dish: Pick<DishRow, "veg_type" | "jain_friendly">,
  diet: Diet,
): boolean {
  switch (diet) {
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly === 1;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return true;
  }
}

/**
 * Returns overlapping allergens between a dish and a user's declared allergens.
 */
export function findMatchingAllergens(dishAllergens: string[], userAllergens: string[]): string[] {
  const dishSet = new Set(dishAllergens.map(normalizeAllergen));
  return [...new Set(userAllergens.map(normalizeAllergen))].filter((a) => dishSet.has(a));
}

/**
 * Rejects closed restaurants deterministically in backend code.
 */
export function assertRestaurantOpen(restaurant: Pick<RestaurantRow, "id" | "name" | "is_open">): void {
  if (restaurant.is_open !== 1) {
    throw new AppError(
      409,
      "RESTAURANT_CLOSED",
      `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders.`,
      { restaurant_id: restaurant.id, restaurant_name: restaurant.name },
    );
  }
}

/**
 * Finds up to 5 safe alternative dishes from the same restaurant matching the
 * user's diet and free of all user-declared allergens.
 */
export function findSafeAlternatives(
  db: AppDatabase,
  restaurantId: string,
  user: Pick<PublicUser, "diet" | "allergens">,
  excludeDishId?: string,
  limit = 5,
): Array<{ id: string; name: string; veg_type: VegType; jain_friendly: boolean; price: number; spice_level: number }> {
  const rows = db
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC")
    .all(restaurantId) as unknown as DishRow[];

  const alternatives: Array<{
    id: string;
    name: string;
    veg_type: VegType;
    jain_friendly: boolean;
    price: number;
    spice_level: number;
  }> = [];

  for (const row of rows) {
    if (excludeDishId && row.id === excludeDishId) continue;
    if (!isDishAllowedForDiet(row, user.diet)) continue;
    const dishAllergens = parseDishAllergens(row.allergens_json);
    if (findMatchingAllergens(dishAllergens, user.allergens).length > 0) continue;
    alternatives.push({
      id: row.id,
      name: row.name,
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly === 1,
      price: row.price,
      spice_level: row.spice_level,
    });
    if (alternatives.length >= limit) break;
  }

  return alternatives;
}

/**
 * Hard-enforces user diet and allergen restrictions for a specific dish.
 * Returns safe alternatives from the same restaurant in error details.
 */
export function assertDishSafeForUser(
  db: AppDatabase,
  dish: DishRow,
  user: Pick<PublicUser, "diet" | "allergens">,
): void {
  if (!isDishAllowedForDiet(dish, user.diet)) {
    const alternatives = findSafeAlternatives(db, dish.restaurant_id, user, dish.id);
    const reason =
      user.diet === "jain"
        ? "is not Jain-friendly vegetarian"
        : user.diet === "veg"
          ? `is "${dish.veg_type}" and not allowed for a vegetarian profile`
          : `is "${dish.veg_type}" and not allowed for an eggetarian profile`;

    throw new AppError(
      422,
      "DIET_VIOLATION",
      `"${dish.name}" (${dish.id}) ${reason}.`,
      {
        dish_id: dish.id,
        dish_name: dish.name,
        dish_veg_type: dish.veg_type,
        dish_jain_friendly: dish.jain_friendly === 1,
        user_diet: user.diet,
        safe_alternatives: alternatives,
      },
    );
  }

  const dishAllergens = parseDishAllergens(dish.allergens_json);
  const matching = findMatchingAllergens(dishAllergens, user.allergens);
  if (matching.length > 0) {
    const alternatives = findSafeAlternatives(db, dish.restaurant_id, user, dish.id);
    throw new AppError(
      422,
      "ALLERGEN_VIOLATION",
      `"${dish.name}" (${dish.id}) contains restricted allergen(s): ${matching.join(", ")}.`,
      {
        dish_id: dish.id,
        dish_name: dish.name,
        matched_allergens: matching,
        dish_allergens: dishAllergens,
        safe_alternatives: alternatives,
      },
    );
  }
}

/**
 * Consistently calculates subtotal, delivery fee, GST/tax, and grand total.
 * Empty carts always return zeros.
 */
export function calculatePricing(subtotalRaw: number): PricingBreakdown {
  const env = getEnv();
  const subtotal = roundMoney(Math.max(0, subtotalRaw));
  if (subtotal === 0) {
    return {
      subtotal: 0,
      delivery_fee: 0,
      free_delivery_threshold: env.FREE_DELIVERY_THRESHOLD_INR,
      tax_rate: env.TAX_RATE,
      tax: 0,
      total: 0,
    };
  }

  const delivery_fee =
    subtotal >= env.FREE_DELIVERY_THRESHOLD_INR ? 0 : roundMoney(env.DELIVERY_FEE_INR);
  const tax = roundMoney(subtotal * env.TAX_RATE);
  const total = roundMoney(subtotal + delivery_fee + tax);

  return {
    subtotal,
    delivery_fee,
    free_delivery_threshold: env.FREE_DELIVERY_THRESHOLD_INR,
    tax_rate: env.TAX_RATE,
    tax,
    total,
  };
}

/**
 * Evaluates soft budget preference warnings and the mandatory > ₹2,000
 * high-value explicit acknowledgement threshold.
 */
export function evaluateBudgetAndHighValue(
  total: number,
  userBudget: number | null,
): BudgetAndRiskEvaluation {
  const env = getEnv();
  const threshold = env.HIGH_VALUE_THRESHOLD_INR;
  const warnings: string[] = [];

  const budget_exceeded = userBudget !== null && total > userBudget;
  const budget_delta = budget_exceeded && userBudget !== null ? roundMoney(total - userBudget) : 0;

  if (budget_exceeded && userBudget !== null) {
    warnings.push(
      `Order total ₹${total.toFixed(2)} exceeds your preferred budget of ₹${userBudget.toFixed(2)} by ₹${budget_delta.toFixed(2)}.`,
    );
  }

  const requires_high_value_ack = total > threshold;
  if (requires_high_value_ack) {
    warnings.push(
      `High-value order: total ₹${total.toFixed(2)} exceeds ₹${threshold.toFixed(2)}. Explicit additional acknowledgement is required before placing this order.`,
    );
  }

  return {
    budget: userBudget,
    budget_exceeded,
    budget_delta,
    requires_high_value_ack,
    high_value_threshold: threshold,
    warnings,
  };
}
