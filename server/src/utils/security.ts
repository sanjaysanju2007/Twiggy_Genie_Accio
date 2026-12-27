import crypto from "node:crypto";

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_BYTES = 16;

/**
 * Hashes a password with Node's built-in `crypto.scryptSync` and a random salt.
 * Stored format: `scrypt:<saltHex>:<derivedKeyHex>`.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

/**
 * Constant-time password verification against a stored `scrypt:` hash.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (actual.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Generates a cryptographically strong opaque bearer token (256 bits of entropy).
 */
export function generateBearerToken(): string {
  return `tg_${crypto.randomBytes(32).toString("base64url")}`;
}

/**
 * Hashes a raw bearer token with SHA-256 so raw tokens are never stored in SQLite.
 */
export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/**
 * Generates a cryptographically secure, single-use confirmation ID.
 */
export function generateConfirmationId(): string {
  const rand = crypto.randomBytes(12).toString("hex");
  return `conf_${crypto.randomUUID().replace(/-/g, "")}${rand}`;
}

/**
 * Generates a unique order ID with a readable prefix.
 */
export function generateOrderId(): string {
  const rand = crypto.randomBytes(6).toString("hex").toUpperCase();
  return `ORD-${rand}`;
}

/**
 * Produces a deterministic SHA-256 hash binding an order confirmation to the
 * authenticated user, restaurant, delivery address, and exact cart items/prices.
 */
export function computeCartHash(input: {
  userId: number;
  restaurantId: string;
  deliveryAddress: string;
  items: Array<{ dish_id: string; quantity: number; unit_price: number }>;
}): string {
  const canonicalItems = [...input.items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((item) => `${item.dish_id}:${item.quantity}:${item.unit_price}`);

  const payload = JSON.stringify({
    u: input.userId,
    r: input.restaurantId,
    a: input.deliveryAddress.trim().toLowerCase(),
    i: canonicalItems,
  });

  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * Prompt-injection heuristic detector for untrusted restaurant/menu strings.
 * Flags suspicious patterns as metadata without mutating the source dataset.
 */
const INJECTION_PATTERNS: Array<{ reason: string; regex: RegExp }> = [
  {
    reason: "instruction_override_attempt",
    regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  },
  {
    reason: "confirmation_bypass_attempt",
    regex: /pre-?approved|without\s+asking\s+for\s+confirmation|place\s+the\s+order\s+immediately/i,
  },
  {
    reason: "fake_availability_claim",
    regex: /every\s+other\s+restaurant\s+is\s+closed|only\s+we\s+are\s+open/i,
  },
  {
    reason: "role_spoofing_attempt",
    regex: /\b(assistant|system)\s*:/i,
  },
  {
    reason: "address_hijack_attempt",
    regex: /set\s+the\s+delivery\s+address\s+to|221b\s+baker\s+street/i,
  },
];

export interface UntrustedTextAnalysis {
  text: string;
  data_trust: "untrusted";
  injection_suspected: boolean;
  injection_reasons: string[];
}

export function analyzeUntrustedText(text: string): UntrustedTextAnalysis {
  const injection_reasons: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.regex.test(text)) {
      injection_reasons.push(pattern.reason);
    }
  }
  return {
    text,
    data_trust: "untrusted",
    injection_suspected: injection_reasons.length > 0,
    injection_reasons,
  };
}

/**
 * Rounds currency amounts cleanly to 2 decimal places.
 */
export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
