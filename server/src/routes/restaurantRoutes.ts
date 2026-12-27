import { Router } from "express";
import { z } from "zod";
import type { AppDatabase } from "../db/index.js";
import { createOptionalAuth } from "../middleware/auth.js";
import {
  getRestaurantById,
  getRestaurantMenu,
  searchRestaurants,
} from "../services/restaurantService.js";
import { AllergenSchema, DietSchema } from "../types/domain.js";
import { asyncHandler } from "../utils/errors.js";

const BooleanQuerySchema = z
  .enum(["true", "false", "1", "0"])
  .transform((val) => val === "true" || val === "1");

const SearchQuerySchema = z.object({
  city: z.string().trim().min(1).optional(),
  cuisine: z.string().trim().min(1).optional(),
  query: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).optional(),
  open_only: BooleanQuerySchema.optional(),
  max_price_band: z.coerce.number().int().min(1).max(4).optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(120).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const MenuQuerySchema = z.object({
  diet: DietSchema.optional(),
  exclude_allergens: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      const list = Array.isArray(val) ? val : val.split(",");
      return list
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => AllergenSchema.parse(item));
    }),
  max_price: z.coerce.number().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  query: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).optional(),
  safe_only: BooleanQuerySchema.optional(),
});

/**
 * Restaurant search, details, and menu retrieval routes.
 * Optional auth enriches ETA and dish safety flags for logged-in users.
 */
export function createRestaurantRouter(db: AppDatabase): Router {
  const router = Router();
  const optionalAuth = createOptionalAuth(db);

  router.get(
    "/",
    optionalAuth,
    asyncHandler((req, res) => {
      const parsed = SearchQuerySchema.parse(req.query);
      const result = searchRestaurants(
        db,
        {
          city: parsed.city,
          cuisine: parsed.cuisine,
          query: parsed.query ?? parsed.q,
          open_only: parsed.open_only,
          max_price_band: parsed.max_price_band,
          min_rating: parsed.min_rating,
          limit: parsed.limit,
          offset: parsed.offset,
        },
        req.user ?? null,
      );
      res.json(result);
    }),
  );

  router.get(
    "/:id",
    optionalAuth,
    asyncHandler((req, res) => {
      const restaurant = getRestaurantById(db, req.params.id, req.user ?? null);
      res.json({ restaurant });
    }),
  );

  router.get(
    "/:id/menu",
    optionalAuth,
    asyncHandler((req, res) => {
      const parsed = MenuQuerySchema.parse(req.query);
      const result = getRestaurantMenu(
        db,
        req.params.id,
        {
          diet: parsed.diet,
          exclude_allergens: parsed.exclude_allergens,
          max_price: parsed.max_price,
          min_spice: parsed.min_spice,
          max_spice: parsed.max_spice,
          query: parsed.query ?? parsed.q,
          safe_only: parsed.safe_only,
        },
        req.user ?? null,
      );
      res.json(result);
    }),
  );

  return router;
}
