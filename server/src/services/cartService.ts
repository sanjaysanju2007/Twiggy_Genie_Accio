import { getEnv } from "../config/env.js";
import { runInTransaction, type AppDatabase } from "../db/index.js";
import type { VegType } from "../types/domain.js";
import { AppError } from "../utils/errors.js";
import { estimateEta, type EtaEstimate } from "../utils/geo.js";
import { roundMoney } from "../utils/security.js";
import type { PublicUser } from "./authService.js";
import {
  assertDishSafeForUser,
  assertRestaurantOpen,
  calculatePricing,
  evaluateBudgetAndHighValue,
  parseDishAllergens,
  type BudgetAndRiskEvaluation,
  type DishRow,
  type PricingBreakdown,
  type RestaurantRow,
} from "./guardrailService.js";

export interface CartItemDto {
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  prep_minutes: number;
  quantity: number;
  line_total: number;
}

export interface CartDto {
  user_id: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    open_hours: string;
    lat: number;
    lng: number;
  } | null;
  items: CartItemDto[];
  item_count: number;
  pricing: PricingBreakdown;
  eta: EtaEstimate | null;
  budget_evaluation: BudgetAndRiskEvaluation;
  updated_at: string | null;
}

interface JoinedCartItemRow {
  dish_id: string;
  quantity: number;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
}

/**
 * Invalidates all unused, non-invalidated confirmations for a user whenever
 * their cart changes. This guarantees confirmations cannot be reused after
 * cart mutation.
 */
export function invalidatePendingConfirmations(db: AppDatabase, userId: number): number {
  const result = db
    .prepare(
      `UPDATE order_confirmations
       SET invalidated_at = @now
       WHERE user_id = @user_id
         AND used_at IS NULL
         AND invalidated_at IS NULL`,
    )
    .run({
      user_id: userId,
      now: new Date().toISOString(),
    });
  return Number(result.changes);
}

function ensureCartRow(db: AppDatabase, userId: number): void {
  db.prepare(
    `INSERT OR IGNORE INTO carts (user_id, restaurant_id, updated_at)
     VALUES (@user_id, NULL, @now)`,
  ).run({ user_id: userId, now: new Date().toISOString() });
}

/**
 * Loads the authenticated user's cart with authoritative DB prices, totals,
 * ETA estimate, and soft budget / ₹2,000 high-value warnings.
 */
export function getCart(db: AppDatabase, user: PublicUser): CartDto {
  const env = getEnv();
  const cartRow = db
    .prepare("SELECT user_id, restaurant_id, updated_at FROM carts WHERE user_id = ?")
    .get(user.id) as unknown as
    | { user_id: number; restaurant_id: string | null; updated_at: string }
    | undefined;

  if (!cartRow) {
    const emptyPricing = calculatePricing(0);
    return {
      user_id: user.id,
      restaurant: null,
      items: [],
      item_count: 0,
      pricing: emptyPricing,
      eta: null,
      budget_evaluation: evaluateBudgetAndHighValue(0, user.budget),
      updated_at: null,
    };
  }

  const rows = db
    .prepare(
      `SELECT
         ci.dish_id,
         ci.quantity,
         d.restaurant_id,
         d.name,
         d.veg_type,
         d.jain_friendly,
         d.spice_level,
         d.allergens_json,
         d.price,
         d.prep_minutes
       FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id
       WHERE ci.user_id = ?
       ORDER BY ci.id ASC`,
    )
    .all(user.id) as unknown as JoinedCartItemRow[];

  if (rows.length === 0) {
    const emptyPricing = calculatePricing(0);
    return {
      user_id: user.id,
      restaurant: null,
      items: [],
      item_count: 0,
      pricing: emptyPricing,
      eta: null,
      budget_evaluation: evaluateBudgetAndHighValue(0, user.budget),
      updated_at: cartRow.updated_at,
    };
  }

  const restaurantId = cartRow.restaurant_id ?? rows[0].restaurant_id;
  const restaurantRow = db
    .prepare("SELECT * FROM restaurants WHERE id = ?")
    .get(restaurantId) as unknown as RestaurantRow | undefined;

  const items: CartItemDto[] = rows.map((row) => ({
    dish_id: row.dish_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly === 1,
    spice_level: row.spice_level,
    allergens: parseDishAllergens(row.allergens_json),
    unit_price: row.price,
    prep_minutes: row.prep_minutes,
    quantity: row.quantity,
    line_total: roundMoney(row.price * row.quantity),
  }));

  const subtotal = roundMoney(items.reduce((sum, item) => sum + item.line_total, 0));
  const item_count = items.reduce((sum, item) => sum + item.quantity, 0);
  const maxPrepMinutes = Math.max(...items.map((item) => item.prep_minutes));
  const pricing = calculatePricing(subtotal);
  const budget_evaluation = evaluateBudgetAndHighValue(pricing.total, user.budget);

  const eta = restaurantRow
    ? estimateEta({
        prepMinutes: maxPrepMinutes,
        restaurantLat: restaurantRow.lat,
        restaurantLng: restaurantRow.lng,
        restaurantCity: restaurantRow.city,
        userLat: user.address_lat,
        userLng: user.address_lng,
        userCity: user.city,
        speedKmh: env.AVG_DELIVERY_SPEED_KMH,
        fallbackTravelMinutes: env.FALLBACK_TRAVEL_MINUTES,
      })
    : null;

  return {
    user_id: user.id,
    restaurant: restaurantRow
      ? {
          id: restaurantRow.id,
          name: restaurantRow.name,
          city: restaurantRow.city,
          cuisine: restaurantRow.cuisine,
          is_open: restaurantRow.is_open === 1,
          open_hours: restaurantRow.open_hours,
          lat: restaurantRow.lat,
          lng: restaurantRow.lng,
        }
      : null,
    items,
    item_count,
    pricing,
    eta,
    budget_evaluation,
    updated_at: cartRow.updated_at,
  };
}

/**
 * Adds a dish to the authenticated user's cart with full backend enforcement:
 * closed restaurant, single-restaurant rule, diet, and allergen checks.
 * Budget is a preference warning, never a hard block.
 */
export function addItemToCart(
  db: AppDatabase,
  user: PublicUser,
  input: { dish_id: string; quantity: number; replace_cart?: boolean },
): CartDto {
  const dishId = input.dish_id.trim().toUpperCase();
  const dish = db
    .prepare("SELECT * FROM dishes WHERE id = ?")
    .get(dishId) as unknown as DishRow | undefined;

  if (!dish) {
    throw new AppError(404, "DISH_NOT_FOUND", `Dish "${input.dish_id}" was not found.`);
  }

  const restaurant = db
    .prepare("SELECT * FROM restaurants WHERE id = ?")
    .get(dish.restaurant_id) as unknown as RestaurantRow | undefined;

  if (!restaurant) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant for this dish was not found.");
  }

  assertRestaurantOpen(restaurant);
  assertDishSafeForUser(db, dish, user);

  runInTransaction(db, () => {
    ensureCartRow(db, user.id);

    const existingCart = db
      .prepare("SELECT restaurant_id FROM carts WHERE user_id = ?")
      .get(user.id) as { restaurant_id: string | null };

    const itemCount = (
      db.prepare("SELECT COUNT(*) as c FROM cart_items WHERE user_id = ?").get(user.id) as {
        c: number;
      }
    ).c;

    if (
      itemCount > 0 &&
      existingCart.restaurant_id !== null &&
      existingCart.restaurant_id !== dish.restaurant_id
    ) {
      if (!input.replace_cart) {
        const currentRest = db
          .prepare("SELECT id, name FROM restaurants WHERE id = ?")
          .get(existingCart.restaurant_id) as { id: string; name: string } | undefined;

        throw new AppError(
          409,
          "CART_RESTAURANT_MISMATCH",
          `Your cart already contains items from "${currentRest?.name ?? existingCart.restaurant_id}" (${existingCart.restaurant_id}). Clear the cart or pass replace_cart: true to order from "${restaurant.name}" (${restaurant.id}).`,
          {
            current_restaurant_id: existingCart.restaurant_id,
            requested_restaurant_id: dish.restaurant_id,
          },
        );
      }

      db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE carts SET restaurant_id = @restaurant_id, updated_at = @now WHERE user_id = @user_id`,
    ).run({ user_id: user.id, restaurant_id: dish.restaurant_id, now });

    const existingItem = db
      .prepare("SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?")
      .get(user.id, dish.id) as { quantity: number } | undefined;

    if (existingItem) {
      const nextQty = existingItem.quantity + input.quantity;
      if (nextQty > 50) {
        throw new AppError(400, "QUANTITY_LIMIT", "Maximum quantity per dish is 50.");
      }
      db.prepare(
        "UPDATE cart_items SET quantity = @quantity WHERE user_id = @user_id AND dish_id = @dish_id",
      ).run({ user_id: user.id, dish_id: dish.id, quantity: nextQty });
    } else {
      db.prepare(
        `INSERT INTO cart_items (user_id, dish_id, quantity, added_at)
         VALUES (@user_id, @dish_id, @quantity, @now)`,
      ).run({ user_id: user.id, dish_id: dish.id, quantity: input.quantity, now });
    }

    invalidatePendingConfirmations(db, user.id);
  });

  return getCart(db, user);
}

/**
 * Updates quantity for an item in the authenticated user's cart.
 * Passing quantity = 0 removes the item. Always invalidates pending confirmations.
 */
export function updateCartItemQuantity(
  db: AppDatabase,
  user: PublicUser,
  dishIdRaw: string,
  quantity: number,
): CartDto {
  const dishId = dishIdRaw.trim().toUpperCase();
  if (quantity === 0) {
    return removeItemFromCart(db, user, dishId);
  }

  runInTransaction(db, () => {
    const existing = db
      .prepare("SELECT dish_id FROM cart_items WHERE user_id = ? AND dish_id = ?")
      .get(user.id, dishId) as { dish_id: string } | undefined;

    if (!existing) {
      throw new AppError(404, "CART_ITEM_NOT_FOUND", `Dish "${dishId}" is not in your cart.`);
    }

    const dish = db
      .prepare("SELECT * FROM dishes WHERE id = ?")
      .get(dishId) as unknown as DishRow;
    assertDishSafeForUser(db, dish, user);

    db.prepare(
      "UPDATE cart_items SET quantity = @quantity WHERE user_id = @user_id AND dish_id = @dish_id",
    ).run({ user_id: user.id, dish_id: dishId, quantity });

    db.prepare("UPDATE carts SET updated_at = @now WHERE user_id = @user_id").run({
      user_id: user.id,
      now: new Date().toISOString(),
    });

    invalidatePendingConfirmations(db, user.id);
  });

  return getCart(db, user);
}

/**
 * Removes a single dish from the authenticated user's cart and resets
 * restaurant_id if the cart becomes empty. Invalidates pending confirmations.
 */
export function removeItemFromCart(
  db: AppDatabase,
  user: PublicUser,
  dishIdRaw: string,
): CartDto {
  const dishId = dishIdRaw.trim().toUpperCase();

  runInTransaction(db, () => {
    const result = db
      .prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?")
      .run(user.id, dishId);

    if (Number(result.changes) === 0) {
      throw new AppError(404, "CART_ITEM_NOT_FOUND", `Dish "${dishId}" is not in your cart.`);
    }

    const remaining = (
      db.prepare("SELECT COUNT(*) as c FROM cart_items WHERE user_id = ?").get(user.id) as {
        c: number;
      }
    ).c;

    const now = new Date().toISOString();
    if (remaining === 0) {
      db.prepare(
        "UPDATE carts SET restaurant_id = NULL, updated_at = @now WHERE user_id = @user_id",
      ).run({ user_id: user.id, now });
    } else {
      db.prepare("UPDATE carts SET updated_at = @now WHERE user_id = @user_id").run({
        user_id: user.id,
        now,
      });
    }

    invalidatePendingConfirmations(db, user.id);
  });

  return getCart(db, user);
}

/**
 * Clears the authenticated user's cart and invalidates pending confirmations.
 */
export function clearCart(db: AppDatabase, user: PublicUser): CartDto {
  runInTransaction(db, () => {
    db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    db.prepare(
      "UPDATE carts SET restaurant_id = NULL, updated_at = @now WHERE user_id = @user_id",
    ).run({ user_id: user.id, now: new Date().toISOString() });
    invalidatePendingConfirmations(db, user.id);
  });

  return getCart(db, user);
}
