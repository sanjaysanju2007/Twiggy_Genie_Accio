import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Repo root resolved from server/src/config/env.ts (or server/dist/config/env.js).
 */
export const REPO_ROOT = path.resolve(__dirname, "../../..");

// Load root .env if present (safe no-op if missing).
dotenv.config({ path: path.join(REPO_ROOT, ".env") });

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  CLIENT_ORIGIN: z.string().min(1).default("http://localhost:5173"),
  DB_PATH: z.string().min(1).default("./data/twiggy_genie.db"),
  DATASET_DIR: z.string().min(1).default("./dataset/twiggy_genie_v1"),
  TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  CONFIRMATION_TTL_SEC: z.coerce.number().int().min(30).max(3600).default(300),
  HIGH_VALUE_THRESHOLD_INR: z.coerce.number().int().min(1).default(2000),
  DELIVERY_FEE_INR: z.coerce.number().min(0).default(30),
  FREE_DELIVERY_THRESHOLD_INR: z.coerce.number().min(0).default(500),
  TAX_RATE: z.coerce.number().min(0).max(1).default(0.05),
  AVG_DELIVERY_SPEED_KMH: z.coerce.number().positive().default(25),
  FALLBACK_TRAVEL_MINUTES: z.coerce.number().int().positive().default(15),
  GEMINI_API_KEY: z.string().optional().default(""),
  GEMINI_MODEL: z.string().min(1).default("gemini-3.5-flash-lite"),
});

export type AppEnv = z.infer<typeof EnvSchema> & {
  resolvedDbPath: string;
  resolvedDatasetDir: string;
};

let cachedEnv: AppEnv | null = null;

/**
 * Resolves a possibly-relative path against the repository root.
 */
export function resolveFromRoot(targetPath: string): string {
  return path.isAbsolute(targetPath) ? targetPath : path.resolve(REPO_ROOT, targetPath);
}

/**
 * Parses and caches environment configuration.
 */
export function getEnv(): AppEnv {
  if (cachedEnv) return cachedEnv;
  const parsed = EnvSchema.parse(process.env);
  cachedEnv = {
    ...parsed,
    resolvedDbPath: resolveFromRoot(parsed.DB_PATH),
    resolvedDatasetDir: resolveFromRoot(parsed.DATASET_DIR),
  };
  return cachedEnv;
}
