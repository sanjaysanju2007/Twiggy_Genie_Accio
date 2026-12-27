import { getEnv } from "../config/env.js";
import { runInTransaction, type AppDatabase } from "../db/index.js";
import type { OrderStatus } from "../types/domain.js";
import { AppError } from "../utils/errors.js";
import { estimateEta, type EtaSource } from "../utils/geo.js";
import {
  computeCartHash,
  generateConfirmationId,
  generateOrderId,
  roundMoney,
} from "../utils/security.js";
import type { PublicUser } from "./authService.js";
import { getCart, invalidatePendingConfirmations } from "./cartService.js";
import {
  assertDishSafeForUser,
  assertRestaurantOpen,
  calculatePricing,
  evaluateBudgetAndHighValue,
  type DishRow,
  type RestaurantRow,
} from "./guardrailService.js";

const NEXT_LIFECYCLE_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED",
  ACCEPTED: "PREPARING",
  PREPARING: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED",
};

const CANCELLABLE_STATUSES = new Set<OrderStatus>(["PLACED", "ACCEPTED"]);

interface ConfirmationRow {
  confirmation_id: string;
  user_id: number;
  restaurant_id: string;
  cart_snapshot_json: string;
  cart_hash: string;
  delivery_address: string;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  requires_high_value_ack: number;
  budget_exceeded: number;
  eta_minutes: number;
  eta_is_estimate: number;
  eta_source: EtaSource;
  expires_at: string;
  used_at: string | null;
  invalidated_at: string | null;
  created_at: string;
}

interface OrderRow {
  id: string;
  user_id: number;
  restaurant_id: string;
  confirmation_id: string;
  status: OrderStatus;
  delivery_address: string;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  eta_minutes: number;
  eta_is_estimate: number;
  eta_source: EtaSource;
  high_value_acknowledged: number;
  created_at: string;
  updated_at: string;
  cancelled_at: string | null;
}

export interface OrderPreviewDto {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
  };
  delivery_address: string;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  pricing: {
    subtotal: number;
    delivery_fee: number;
    tax: number;
    total: number;
  };
  eta: {
    eta_minutes: number;
    eta_is_estimate: boolean;
    eta_source: EtaSource;
    distance_km: number | null;
    eta_note: string;
  };
  budget_evaluation: {
    budget: number | null;
    budget_exceeded: boolean;
    budget_delta: number;
    requires_high_value_ack: boolean;
    high_value_threshold: number;
    warnings: string[];
  };
  confirmation_required_message: string;
}

export interface OrderDto {
  id: string;
  user_id: number;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_city: string;
  confirmation_id: string;
  status: OrderStatus;
  delivery_address: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  pricing: {
    subtotal: number;
    delivery_fee: number;
    tax: number;
    total: number;
  };
  eta: {
    eta_minutes: number;
    eta_is_estimate: boolean;
    eta_source: EtaSource;
  };
  high_value_acknowledged: boolean;
  cancellable: boolean;
  timeline: Array<{
    from_status: string | null;
    to_status: OrderStatus;
    note: string | null;
    created_at: string;
  }>;
  created_at: string;
  updated_at: string;
  cancelled_at: string | null;
}

/**
 * Generates an authoritative order preview and issues a cryptographically
 * secure, single-use, 5-minute confirmation ID bound to the user, restaurant,
 * delivery address, and exact cart snapshot hash.
 */
export function previewOrder(
  db: AppDatabase,
  user: PublicUser,
  input?: { delivery_address?: string; address_lat?: number; address_lng?: number },
): OrderPreviewDto {
  const env = getEnv();
  const cart = getCart(db, user);

  if (cart.items.length === 0 || !cart.restaurant) {
    throw new AppError(400, "CART_EMPTY", "Your cart is empty. Add items before previewing an order.");
  }

  const restaurant = db
    .prepare("SELECT * FROM restaurants WHERE id = ?")
    .get(cart.restaurant.id) as unknown as RestaurantRow | undefined;

  if (!restaurant) {
    throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant no longer exists.");
  }

  // Re-validate restaurant open status and every dish's safety against current user profile.
  assertRestaurantOpen(restaurant);

  const snapshotItems: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }> = [];

  let subtotal = 0;
  let maxPrepMinutes = 10;

  for (const item of cart.items) {
    const dish = db
      .prepare("SELECT * FROM dishes WHERE id = ?")
      .get(item.dish_id) as unknown as DishRow | undefined;
    if (!dish) {
      throw new AppError(404, "DISH_NOT_FOUND", `Dish "${item.dish_id}" is no longer available.`);
    }
    assertDishSafeForUser(db, dish, user);
    const lineTotal = roundMoney(dish.price * item.quantity);
    subtotal = roundMoney(subtotal + lineTotal);
    maxPrepMinutes = Math.max(maxPrepMinutes, dish.prep_minutes);
    snapshotItems.push({
      dish_id: dish.id,
      name: dish.name,
      quantity: item.quantity,
      unit_price: dish.price,
      line_total: lineTotal,
    });
  }

  const deliveryAddress = (
    input?.delivery_address?.trim() ||
    user.default_address?.trim() ||
    `Default delivery address, ${user.city}`
  ).slice(0, 300);

  const pricing = calculatePricing(subtotal);
  const budgetEval = evaluateBudgetAndHighValue(pricing.total, user.budget);

  const eta = estimateEta({
    prepMinutes: maxPrepMinutes,
    restaurantLat: restaurant.lat,
    restaurantLng: restaurant.lng,
    restaurantCity: restaurant.city,
    userLat: input?.address_lat ?? user.address_lat,
    userLng: input?.address_lng ?? user.address_lng,
    userCity: user.city,
    speedKmh: env.AVG_DELIVERY_SPEED_KMH,
    fallbackTravelMinutes: env.FALLBACK_TRAVEL_MINUTES,
  });

  const cartHash = computeCartHash({
    userId: user.id,
    restaurantId: restaurant.id,
    deliveryAddress,
    items: snapshotItems.map((i) => ({
      dish_id: i.dish_id,
      quantity: i.quantity,
      unit_price: i.unit_price,
    })),
  });

  const confirmationId = generateConfirmationId();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + env.CONFIRMATION_TTL_SEC * 1000);

  runInTransaction(db, () => {
    invalidatePendingConfirmations(db, user.id);

    db.prepare(
      `INSERT INTO order_confirmations (
         confirmation_id, user_id, restaurant_id, cart_snapshot_json, cart_hash,
         delivery_address, subtotal, delivery_fee, tax, total,
         requires_high_value_ack, budget_exceeded, eta_minutes, eta_is_estimate,
         eta_source, expires_at, created_at
       ) VALUES (
         @confirmation_id, @user_id, @restaurant_id, @cart_snapshot_json, @cart_hash,
         @delivery_address, @subtotal, @delivery_fee, @tax, @total,
         @requires_high_value_ack, @budget_exceeded, @eta_minutes, @eta_is_estimate,
         @eta_source, @expires_at, @created_at
       )`,
    ).run({
      confirmation_id: confirmationId,
      user_id: user.id,
      restaurant_id: restaurant.id,
      cart_snapshot_json: JSON.stringify(snapshotItems),
      cart_hash: cartHash,
      delivery_address: deliveryAddress,
      subtotal: pricing.subtotal,
      delivery_fee: pricing.delivery_fee,
      tax: pricing.tax,
      total: pricing.total,
      requires_high_value_ack: budgetEval.requires_high_value_ack ? 1 : 0,
      budget_exceeded: budgetEval.budget_exceeded ? 1 : 0,
      eta_minutes: eta.eta_minutes,
      eta_is_estimate: eta.eta_is_estimate ? 1 : 0,
      eta_source: eta.eta_source,
      expires_at: expiresAt.toISOString(),
      created_at: createdAt.toISOString(),
    });
  });

  const confirmationMsg = budgetEval.requires_high_value_ack
    ? `Total ₹${pricing.total.toFixed(2)} exceeds ₹${budgetEval.high_value_threshold}. Confirm explicitly with both confirmation_id and high_value_acknowledged: true to place the order.`
    : `Review your order total of ₹${pricing.total.toFixed(2)} and confirm with confirmation_id before it expires in ${env.CONFIRMATION_TTL_SEC}s.`;

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: env.CONFIRMATION_TTL_SEC,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      is_open: true,
    },
    delivery_address: deliveryAddress,
    items: snapshotItems,
    pricing: {
      subtotal: pricing.subtotal,
      delivery_fee: pricing.delivery_fee,
      tax: pricing.tax,
      total: pricing.total,
    },
    eta: {
      eta_minutes: eta.eta_minutes,
      eta_is_estimate: eta.eta_is_estimate,
      eta_source: eta.eta_source,
      distance_km: eta.distance_km,
      eta_note: eta.eta_note,
    },
    budget_evaluation: budgetEval,
    confirmation_required_message: confirmationMsg,
  };
}

/**
 * Atomically places an order ONLY when backed by a valid, unexpired, single-use
 * confirmation_id bound to the authenticated user and exact current cart snapshot.
 */
export function placeOrder(
  db: AppDatabase,
  user: PublicUser,
  input: { confirmation_id: string; high_value_acknowledged?: boolean },
): OrderDto {
  const confirmationId = input.confirmation_id.trim();

  const orderId = runInTransaction(db, () => {
    const conf = db
      .prepare("SELECT * FROM order_confirmations WHERE confirmation_id = ?")
      .get(confirmationId) as unknown as ConfirmationRow | undefined;

    if (!conf) {
      throw new AppError(400, "CONFIRMATION_INVALID", "Invalid confirmation ID. Call order preview first.");
    }

    if (conf.user_id !== user.id) {
      throw new AppError(
        403,
        "CONFIRMATION_FORBIDDEN",
        "This confirmation ID does not belong to the authenticated user.",
      );
    }

    if (conf.used_at !== null) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation ID has already been used to place an order.",
      );
    }

    if (conf.invalidated_at !== null) {
      throw new AppError(
        409,
        "CONFIRMATION_INVALIDATED",
        "This confirmation ID was invalidated (cart changed or a newer preview was created). Request a fresh preview.",
      );
    }

    if (Date.parse(conf.expires_at) <= Date.now()) {
      throw new AppError(
        410,
        "CONFIRMATION_EXPIRED",
        "This confirmation ID has expired. Request a fresh order preview.",
      );
    }

    // Re-read authoritative live cart & restaurant state inside the transaction.
    const cartRow = db
      .prepare("SELECT restaurant_id FROM carts WHERE user_id = ?")
      .get(user.id) as { restaurant_id: string | null } | undefined;

    const liveItems = db
      .prepare(
        `SELECT ci.dish_id, ci.quantity, d.restaurant_id, d.name, d.price, d.veg_type,
                d.jain_friendly, d.spice_level, d.allergens_json, d.prep_minutes, d.rating
         FROM cart_items ci
         JOIN dishes d ON d.id = ci.dish_id
         WHERE ci.user_id = ?
         ORDER BY ci.id ASC`,
      )
      .all(user.id) as unknown as Array<DishRow & { dish_id: string; quantity: number }>;

    if (liveItems.length === 0 || !cartRow?.restaurant_id) {
      throw new AppError(409, "CART_CHANGED", "Your cart is empty or has changed since preview.");
    }

    const liveHash = computeCartHash({
      userId: user.id,
      restaurantId: cartRow.restaurant_id,
      deliveryAddress: conf.delivery_address,
      items: liveItems.map((item) => ({
        dish_id: item.dish_id,
        quantity: item.quantity,
        unit_price: item.price,
      })),
    });

    if (liveHash !== conf.cart_hash || cartRow.restaurant_id !== conf.restaurant_id) {
      throw new AppError(
        409,
        "CART_CHANGED",
        "Your cart changed after the order preview was generated. Please request a fresh preview.",
      );
    }

    const restaurant = db
      .prepare("SELECT * FROM restaurants WHERE id = ?")
      .get(conf.restaurant_id) as unknown as RestaurantRow | undefined;

    if (!restaurant) {
      throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant no longer exists.");
    }
    assertRestaurantOpen(restaurant);

    for (const item of liveItems) {
      assertDishSafeForUser(
        db,
        {
          id: item.dish_id,
          restaurant_id: item.restaurant_id,
          name: item.name,
          veg_type: item.veg_type,
          jain_friendly: item.jain_friendly,
          spice_level: item.spice_level,
          allergens_json: item.allergens_json,
          price: item.price,
          prep_minutes: item.prep_minutes,
          rating: item.rating,
        },
        user,
      );
    }

    if (conf.requires_high_value_ack === 1 && input.high_value_acknowledged !== true) {
      throw new AppError(
        400,
        "HIGH_VALUE_ACK_REQUIRED",
        `Order total ₹${conf.total.toFixed(2)} exceeds ₹2,000. Explicit high_value_acknowledged: true is required.`,
        { total: conf.total, requires_high_value_ack: true },
      );
    }

    const newOrderId = generateOrderId();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO orders (
         id, user_id, restaurant_id, confirmation_id, status, delivery_address,
         subtotal, delivery_fee, tax, total, eta_minutes, eta_is_estimate,
         eta_source, high_value_acknowledged, created_at, updated_at
       ) VALUES (
         @id, @user_id, @restaurant_id, @confirmation_id, 'PLACED', @delivery_address,
         @subtotal, @delivery_fee, @tax, @total, @eta_minutes, @eta_is_estimate,
         @eta_source, @high_value_acknowledged, @now, @now
       )`,
    ).run({
      id: newOrderId,
      user_id: user.id,
      restaurant_id: conf.restaurant_id,
      confirmation_id: conf.confirmation_id,
      delivery_address: conf.delivery_address,
      subtotal: conf.subtotal,
      delivery_fee: conf.delivery_fee,
      tax: conf.tax,
      total: conf.total,
      eta_minutes: conf.eta_minutes,
      eta_is_estimate: conf.eta_is_estimate,
      eta_source: conf.eta_source,
      high_value_acknowledged: input.high_value_acknowledged === true ? 1 : 0,
      now,
    });

    const insertItem = db.prepare(
      `INSERT INTO order_items (
         order_id, dish_id, dish_name_snapshot, unit_price_snapshot, quantity, line_total
       ) VALUES (
         @order_id, @dish_id, @dish_name_snapshot, @unit_price_snapshot, @quantity, @line_total
       )`,
    );

    for (const item of liveItems) {
      insertItem.run({
        order_id: newOrderId,
        dish_id: item.dish_id,
        dish_name_snapshot: item.name,
        unit_price_snapshot: item.price,
        quantity: item.quantity,
        line_total: roundMoney(item.price * item.quantity),
      });
    }

    db.prepare(
      `INSERT INTO order_events (order_id, from_status, to_status, note, created_at)
       VALUES (@order_id, NULL, 'PLACED', @note, @now)`,
    ).run({
      order_id: newOrderId,
      note: "Order confirmed and placed.",
      now,
    });

    // Consume confirmation atomically & clear cart.
    db.prepare("UPDATE order_confirmations SET used_at = @now WHERE confirmation_id = @id").run({
      id: conf.confirmation_id,
      now,
    });
    db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    db.prepare("UPDATE carts SET restaurant_id = NULL, updated_at = @now WHERE user_id = @user_id").run(
      { user_id: user.id, now },
    );

    return newOrderId;
  });

  return getOrderById(db, user, orderId);
}

function hydrateOrder(db: AppDatabase, row: OrderRow): OrderDto {
  const restaurant = db
    .prepare("SELECT name, city FROM restaurants WHERE id = ?")
    .get(row.restaurant_id) as { name: string; city: string } | undefined;

  const items = db
    .prepare(
      `SELECT dish_id, dish_name_snapshot as name, unit_price_snapshot as unit_price, quantity, line_total
       FROM order_items WHERE order_id = ? ORDER BY id ASC`,
    )
    .all(row.id) as unknown as Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;

  const timeline = db
    .prepare(
      `SELECT from_status, to_status, note, created_at
       FROM order_events WHERE order_id = ? ORDER BY id ASC`,
    )
    .all(row.id) as unknown as Array<{
    from_status: string | null;
    to_status: OrderStatus;
    note: string | null;
    created_at: string;
  }>;

  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: restaurant?.name ?? row.restaurant_id,
    restaurant_city: restaurant?.city ?? "",
    confirmation_id: row.confirmation_id,
    status: row.status,
    delivery_address: row.delivery_address,
    items,
    pricing: {
      subtotal: row.subtotal,
      delivery_fee: row.delivery_fee,
      tax: row.tax,
      total: row.total,
    },
    eta: {
      eta_minutes: row.eta_minutes,
      eta_is_estimate: row.eta_is_estimate === 1,
      eta_source: row.eta_source,
    },
    high_value_acknowledged: row.high_value_acknowledged === 1,
    cancellable: CANCELLABLE_STATUSES.has(row.status),
    timeline,
    created_at: row.created_at,
    updated_at: row.updated_at,
    cancelled_at: row.cancelled_at,
  };
}

/**
 * Lists all orders belonging to the authenticated user (newest first).
 */
export function listOrders(db: AppDatabase, user: PublicUser): OrderDto[] {
  const rows = db
    .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, id DESC")
    .all(user.id) as unknown as OrderRow[];
  return rows.map((row) => hydrateOrder(db, row));
}

/**
 * Fetches a single order scoped strictly to the authenticated user.
 */
export function getOrderById(db: AppDatabase, user: PublicUser, orderIdRaw: string): OrderDto {
  const row = db
    .prepare("SELECT * FROM orders WHERE id = ?")
    .get(orderIdRaw.trim()) as unknown as OrderRow | undefined;

  if (!row || row.user_id !== user.id) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order "${orderIdRaw}" was not found.`);
  }

  return hydrateOrder(db, row);
}

/**
 * Cancels an order belonging to the authenticated user.
 * Allowed ONLY in PLACED or ACCEPTED status.
 */
export function cancelOrder(
  db: AppDatabase,
  user: PublicUser,
  orderIdRaw: string,
  reason?: string,
): OrderDto {
  const orderId = orderIdRaw.trim();

  runInTransaction(db, () => {
    const row = db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(orderId) as unknown as OrderRow | undefined;

    if (!row || row.user_id !== user.id) {
      throw new AppError(404, "ORDER_NOT_FOUND", `Order "${orderId}" was not found.`);
    }

    if (row.status === "CANCELLED") {
      throw new AppError(409, "ORDER_ALREADY_CANCELLED", "This order is already cancelled.");
    }

    if (!CANCELLABLE_STATUSES.has(row.status)) {
      throw new AppError(
        409,
        "ORDER_NOT_CANCELLABLE",
        `Order cannot be cancelled once it is "${row.status}". Cancellation is allowed only in PLACED or ACCEPTED status.`,
        { status: row.status },
      );
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE orders SET status = 'CANCELLED', cancelled_at = @now, updated_at = @now WHERE id = @id`,
    ).run({ id: orderId, now });

    db.prepare(
      `INSERT INTO order_events (order_id, from_status, to_status, note, created_at)
       VALUES (@order_id, @from_status, 'CANCELLED', @note, @now)`,
    ).run({
      order_id: orderId,
      from_status: row.status,
      note: reason?.trim() || "Cancelled by user.",
      now,
    });
  });

  return getOrderById(db, user, orderId);
}

/**
 * Advances an order along the canonical lifecycle:
 * PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 */
export function advanceOrderStatus(
  db: AppDatabase,
  user: PublicUser,
  orderIdRaw: string,
  note?: string,
): OrderDto {
  const orderId = orderIdRaw.trim();

  runInTransaction(db, () => {
    const row = db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(orderId) as unknown as OrderRow | undefined;

    if (!row || row.user_id !== user.id) {
      throw new AppError(404, "ORDER_NOT_FOUND", `Order "${orderId}" was not found.`);
    }

    const nextStatus = NEXT_LIFECYCLE_STATUS[row.status];
    if (!nextStatus) {
      throw new AppError(
        409,
        "ORDER_TERMINAL_STATE",
        `Order in "${row.status}" status cannot be advanced further.`,
        { status: row.status },
      );
    }

    const now = new Date().toISOString();
    db.prepare("UPDATE orders SET status = @status, updated_at = @now WHERE id = @id").run({
      id: orderId,
      status: nextStatus,
      now,
    });

    db.prepare(
      `INSERT INTO order_events (order_id, from_status, to_status, note, created_at)
       VALUES (@order_id, @from_status, @to_status, @note, @now)`,
    ).run({
      order_id: orderId,
      from_status: row.status,
      to_status: nextStatus,
      note: note?.trim() || `Status advanced to ${nextStatus}.`,
      now,
    });
  });

  return getOrderById(db, user, orderId);
}
