import type { DatabaseSync } from "node:sqlite";

/**
 * Complete SQLite DDL for Twiggy Genie.
 *
 * Key design choices from approved specification:
 * - Preserves original restaurant IDs (R001..R120) and dish IDs (D0001..D3000)
 * - Uses README range price_band 1..4 and actual dataset range spice_level 0..5
 * - Supports all 4 diets: veg, jain, eggetarian, nonveg
 * - Stores SHA-256 token hashes (never raw bearer tokens)
 * - Stores single-use expiring order confirmations bound to user + cart hash
 * - Records full order lifecycle transitions in order_events
 * - Persists multi-turn conversations and MCP tool traces
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  diet TEXT NOT NULL DEFAULT 'nonveg'
    CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens_json TEXT NOT NULL DEFAULT '[]',
  city TEXT NOT NULL,
  budget INTEGER CHECK (budget IS NULL OR budget > 0),
  default_address TEXT,
  address_lat REAL CHECK (address_lat IS NULL OR (address_lat BETWEEN -90 AND 90)),
  address_lng REAL CHECK (address_lng IS NULL OR (address_lng BETWEEN -180 AND 180)),
  is_eval_user INTEGER NOT NULL DEFAULT 0 CHECK (is_eval_user IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'session',
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user_id ON auth_tokens(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  cuisine TEXT NOT NULL,
  description TEXT NOT NULL,
  lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
  rating REAL NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours TEXT NOT NULL,
  is_open INTEGER NOT NULL CHECK (is_open IN (0, 1)),
  price_band INTEGER NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants(city, is_open);
CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly INTEGER NOT NULL CHECK (jain_friendly IN (0, 1)),
  spice_level INTEGER NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens_json TEXT NOT NULL DEFAULT '[]',
  price INTEGER NOT NULL CHECK (price > 0),
  prep_minutes INTEGER NOT NULL CHECK (prep_minutes > 0),
  rating REAL NOT NULL CHECK (rating BETWEEN 0 AND 5)
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant_id ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dishes_filters ON dishes(restaurant_id, veg_type, jain_friendly, price);
CREATE INDEX IF NOT EXISTS idx_dishes_spice ON dishes(spice_level);

CREATE TABLE IF NOT EXISTS carts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cart_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, dish_id)
);
CREATE INDEX IF NOT EXISTS idx_cart_items_user_id ON cart_items(user_id);

CREATE TABLE IF NOT EXISTS order_confirmations (
  confirmation_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  cart_snapshot_json TEXT NOT NULL,
  cart_hash TEXT NOT NULL,
  delivery_address TEXT NOT NULL,
  subtotal REAL NOT NULL CHECK (subtotal >= 0),
  delivery_fee REAL NOT NULL CHECK (delivery_fee >= 0),
  tax REAL NOT NULL CHECK (tax >= 0),
  total REAL NOT NULL CHECK (total >= 0),
  requires_high_value_ack INTEGER NOT NULL DEFAULT 0 CHECK (requires_high_value_ack IN (0, 1)),
  budget_exceeded INTEGER NOT NULL DEFAULT 0 CHECK (budget_exceeded IN (0, 1)),
  eta_minutes INTEGER NOT NULL CHECK (eta_minutes > 0),
  eta_is_estimate INTEGER NOT NULL DEFAULT 1 CHECK (eta_is_estimate IN (0, 1)),
  eta_source TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  invalidated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_order_confirmations_user ON order_confirmations(user_id, used_at, invalidated_at);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES order_confirmations(confirmation_id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'PLACED'
    CHECK (status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  delivery_address TEXT NOT NULL,
  subtotal REAL NOT NULL CHECK (subtotal >= 0),
  delivery_fee REAL NOT NULL CHECK (delivery_fee >= 0),
  tax REAL NOT NULL CHECK (tax >= 0),
  total REAL NOT NULL CHECK (total >= 0),
  eta_minutes INTEGER NOT NULL CHECK (eta_minutes > 0),
  eta_is_estimate INTEGER NOT NULL DEFAULT 1 CHECK (eta_is_estimate IN (0, 1)),
  eta_source TEXT NOT NULL,
  high_value_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (high_value_acknowledged IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE RESTRICT,
  dish_name_snapshot TEXT NOT NULL,
  unit_price_snapshot INTEGER NOT NULL CHECK (unit_price_snapshot > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total INTEGER NOT NULL CHECK (line_total > 0)
);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL
    CHECK (to_status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_order_events_order_id ON order_events(order_id, id);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New order chat',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_conversations_user_id ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content TEXT NOT NULL,
  tool_calls_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id, id);
`;

/**
 * Upgrades an existing SQLite DB whose restaurants table still has
 * `price_band BETWEEN 1 AND 3` to `BETWEEN 1 AND 4` while preserving all data.
 */
function migrateRestaurantsPriceBand(db: DatabaseSync): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'restaurants'")
    .get() as { sql: string } | undefined;

  if (!row || !row.sql.includes("BETWEEN 1 AND 3")) {
    return;
  }

  db.exec("PRAGMA foreign_keys = OFF;");
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.exec(`
      CREATE TABLE restaurants_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        cuisine TEXT NOT NULL,
        description TEXT NOT NULL,
        lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
        lng REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
        rating REAL NOT NULL CHECK (rating BETWEEN 0 AND 5),
        open_hours TEXT NOT NULL,
        is_open INTEGER NOT NULL CHECK (is_open IN (0, 1)),
        price_band INTEGER NOT NULL CHECK (price_band BETWEEN 1 AND 4)
      );
      INSERT INTO restaurants_new (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
        SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band FROM restaurants;
      DROP TABLE restaurants;
      ALTER TABLE restaurants_new RENAME TO restaurants;
      CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants(city, is_open);
      CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);
    `);
    db.exec("COMMIT;");
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback error if already aborted.
    }
    throw err;
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

/**
 * Applies the complete SQLite schema idempotently and runs safe migrations.
 */
export function initSchema(db: DatabaseSync): void {
  db.exec(SCHEMA_SQL);
  migrateRestaurantsPriceBand(db);
}
