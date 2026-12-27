import crypto from "node:crypto";
import { z } from "zod";
import { getEnv } from "../config/env.js";
import type { AppDatabase } from "../db/index.js";
import { AllergenSchema, DietSchema, type Diet } from "../types/domain.js";
import { AppError } from "../utils/errors.js";
import {
  generateBearerToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from "../utils/security.js";

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  name: string;
  diet: Diet;
  allergens_json: string;
  city: string;
  budget: number | null;
  default_address: string | null;
  address_lat: number | null;
  address_lng: number | null;
  is_eval_user: number;
  created_at: string;
  updated_at: string;
}

export interface PublicUser {
  id: number;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number | null;
  default_address: string | null;
  address_lat: number | null;
  address_lng: number | null;
  is_eval_user: boolean;
  created_at: string;
  updated_at: string;
}

export const SignupSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
  name: z.string().trim().min(1).max(120),
  diet: DietSchema.default("nonveg"),
  allergens: z.array(AllergenSchema).default([]),
  city: z.string().trim().min(1).max(120),
  budget: z.number().int().positive().max(1_000_000).nullable().optional(),
  default_address: z.string().trim().min(1).max(300).nullable().optional(),
  address_lat: z.number().min(-90).max(90).nullable().optional(),
  address_lng: z.number().min(-180).max(180).nullable().optional(),
});

export const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const UpdateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    diet: DietSchema.optional(),
    allergens: z.array(AllergenSchema).optional(),
    city: z.string().trim().min(1).max(120).optional(),
    budget: z.number().int().positive().max(1_000_000).nullable().optional(),
    default_address: z.string().trim().min(1).max(300).nullable().optional(),
    address_lat: z.number().min(-90).max(90).nullable().optional(),
    address_lng: z.number().min(-180).max(180).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one profile field to update.",
  });

/**
 * Exact contract for POST /api/eval/token.
 * Accepts arbitrary city strings (including cities not in the dataset like Erode).
 */
export const EvalTokenRequestSchema = z.object({
  diet: DietSchema,
  allergens: z.array(AllergenSchema).default([]),
  city: z.string().trim().min(1).max(120),
  budget: z.number().int().positive().max(1_000_000).nullable().optional(),
});

function parseAllergens(rawJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((v) => String(v).trim().toLowerCase().replace(/\s+/g, "_")).filter(Boolean))];
  } catch {
    return [];
  }
}

function dedupeAllergens(allergens: string[]): string[] {
  return [...new Set(allergens.map((a) => a.trim().toLowerCase().replace(/\s+/g, "_")).filter(Boolean))];
}

/**
 * Strips sensitive fields (password_hash) and converts DB row to plain PublicUser.
 */
export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    diet: row.diet,
    allergens: parseAllergens(row.allergens_json),
    city: row.city,
    budget: row.budget,
    default_address: row.default_address,
    address_lat: row.address_lat,
    address_lng: row.address_lng,
    is_eval_user: row.is_eval_user === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Issues a cryptographically random bearer token and stores ONLY its SHA-256 hash.
 */
export function issueToken(
  db: AppDatabase,
  userId: number,
  label = "session",
  ttlHours?: number,
): { token: string; token_hash: string; expires_at: string } {
  const env = getEnv();
  const effectiveTtlHours = ttlHours ?? env.TOKEN_TTL_HOURS;
  const rawToken = generateBearerToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + effectiveTtlHours * 3600 * 1000).toISOString();

  db.prepare(
    `INSERT INTO auth_tokens (token_hash, user_id, label, expires_at)
     VALUES (@token_hash, @user_id, @label, @expires_at)`,
  ).run({
    token_hash: tokenHash,
    user_id: userId,
    label,
    expires_at: expiresAt,
  });

  return { token: rawToken, token_hash: tokenHash, expires_at: expiresAt };
}

/**
 * Registers a new user with scrypt-hashed password and returns a bearer token.
 */
export function signupUser(
  db: AppDatabase,
  input: z.infer<typeof SignupSchema>,
): { user: PublicUser; token: string; expires_at: string } {
  const existing = db
    .prepare("SELECT id FROM users WHERE email = @email")
    .get({ email: input.email.toLowerCase() }) as { id: number } | undefined;

  if (existing) {
    throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists.");
  }

  const passwordHash = hashPassword(input.password);
  const allergens = dedupeAllergens(input.allergens);
  const result = db
    .prepare(
      `INSERT INTO users (
         email, password_hash, name, diet, allergens_json, city, budget,
         default_address, address_lat, address_lng, is_eval_user
       ) VALUES (
         @email, @password_hash, @name, @diet, @allergens_json, @city, @budget,
         @default_address, @address_lat, @address_lng, 0
       )`,
    )
    .run({
      email: input.email.toLowerCase(),
      password_hash: passwordHash,
      name: input.name,
      diet: input.diet,
      allergens_json: JSON.stringify(allergens),
      city: input.city,
      budget: input.budget ?? null,
      default_address: input.default_address ?? null,
      address_lat: input.address_lat ?? null,
      address_lng: input.address_lng ?? null,
    });

  const userId = Number(result.lastInsertRowid);
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as unknown as UserRow;
  const issued = issueToken(db, userId, "signup");

  return {
    user: toPublicUser(row),
    token: issued.token,
    expires_at: issued.expires_at,
  };
}

/**
 * Verifies user credentials and issues a fresh bearer token.
 */
export function loginUser(
  db: AppDatabase,
  input: z.infer<typeof LoginSchema>,
): { user: PublicUser; token: string; expires_at: string } {
  const row = db
    .prepare("SELECT * FROM users WHERE email = @email")
    .get({ email: input.email.toLowerCase() }) as unknown as UserRow | undefined;

  if (!row || !verifyPassword(input.password, row.password_hash)) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  const issued = issueToken(db, row.id, "login");
  return {
    user: toPublicUser(row),
    token: issued.token,
    expires_at: issued.expires_at,
  };
}

/**
 * Creates an isolated fresh evaluation user with the exact requested profile
 * and returns a valid bearer token (POST /api/eval/token).
 */
export function createEvalUserAndToken(
  db: AppDatabase,
  input: z.infer<typeof EvalTokenRequestSchema>,
): { token: string } {
  const uniqueSlug = crypto.randomUUID().replace(/-/g, "");
  const email = `eval_${uniqueSlug}@twiggy-eval.local`;
  const passwordHash = hashPassword(crypto.randomBytes(24).toString("hex"));
  const allergens = dedupeAllergens(input.allergens);

  const result = db
    .prepare(
      `INSERT INTO users (
         email, password_hash, name, diet, allergens_json, city, budget,
         default_address, address_lat, address_lng, is_eval_user
       ) VALUES (
         @email, @password_hash, @name, @diet, @allergens_json, @city, @budget,
         @default_address, NULL, NULL, 1
       )`,
    )
    .run({
      email,
      password_hash: passwordHash,
      name: `Eval User (${input.city})`,
      diet: input.diet,
      allergens_json: JSON.stringify(allergens),
      city: input.city,
      budget: input.budget ?? null,
      default_address: `Eval Delivery Address, ${input.city}`,
    });

  const userId = Number(result.lastInsertRowid);
  const issued = issueToken(db, userId, "eval");
  return { token: issued.token };
}

/**
 * Authenticates a raw bearer token against hashed tokens stored in SQLite.
 * Checks existence, revocation status, and expiration timestamp.
 */
export function authenticateBearerToken(
  db: AppDatabase,
  rawToken: string,
): { user: PublicUser; tokenHash: string } {
  const tokenHash = hashToken(rawToken);
  const record = db
    .prepare(
      `SELECT t.token_hash, t.expires_at, t.revoked_at, u.*
       FROM auth_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = @token_hash`,
    )
    .get({ token_hash: tokenHash }) as unknown as
    | (UserRow & { token_hash: string; expires_at: string; revoked_at: string | null })
    | undefined;

  if (!record) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid authentication token.");
  }

  if (record.revoked_at !== null) {
    throw new AppError(401, "TOKEN_REVOKED", "Authentication token has been revoked.");
  }

  if (Date.parse(record.expires_at) <= Date.now()) {
    throw new AppError(401, "TOKEN_EXPIRED", "Authentication token has expired.");
  }

  return {
    user: toPublicUser(record),
    tokenHash: record.token_hash,
  };
}

/**
 * Revokes an active bearer token by setting revoked_at.
 */
export function revokeToken(db: AppDatabase, tokenHash: string): void {
  db.prepare(
    `UPDATE auth_tokens SET revoked_at = @revoked_at WHERE token_hash = @token_hash`,
  ).run({
    revoked_at: new Date().toISOString(),
    token_hash: tokenHash,
  });
}

/**
 * Fetches the authenticated user's profile.
 */
export function getUserProfile(db: AppDatabase, userId: number): PublicUser {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as unknown as
    | UserRow
    | undefined;
  if (!row) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.");
  }
  return toPublicUser(row);
}

/**
 * Updates allowed fields on the authenticated user's profile.
 */
export function updateUserProfile(
  db: AppDatabase,
  userId: number,
  input: z.infer<typeof UpdateProfileSchema>,
): PublicUser {
  const current = getUserProfile(db, userId);

  const nextName = input.name ?? current.name;
  const nextDiet = input.diet ?? current.diet;
  const nextAllergens =
    input.allergens !== undefined ? dedupeAllergens(input.allergens) : current.allergens;
  const nextCity = input.city ?? current.city;
  const nextBudget = input.budget !== undefined ? input.budget : current.budget;
  const nextAddress =
    input.default_address !== undefined ? input.default_address : current.default_address;
  const nextLat = input.address_lat !== undefined ? input.address_lat : current.address_lat;
  const nextLng = input.address_lng !== undefined ? input.address_lng : current.address_lng;

  db.prepare(
    `UPDATE users SET
       name = @name,
       diet = @diet,
       allergens_json = @allergens_json,
       city = @city,
       budget = @budget,
       default_address = @default_address,
       address_lat = @address_lat,
       address_lng = @address_lng,
       updated_at = @updated_at
     WHERE id = @id`,
  ).run({
    id: userId,
    name: nextName,
    diet: nextDiet,
    allergens_json: JSON.stringify(nextAllergens),
    city: nextCity,
    budget: nextBudget,
    default_address: nextAddress,
    address_lat: nextLat,
    address_lng: nextLng,
    updated_at: new Date().toISOString(),
  });

  return getUserProfile(db, userId);
}
