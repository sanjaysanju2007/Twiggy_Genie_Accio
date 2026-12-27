import { z } from "zod";

/**
 * Supported user diet profiles.
 * Matches POST /api/eval/token requirement: veg, jain, eggetarian, nonveg.
 */
export const DietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export type Diet = z.infer<typeof DietSchema>;

/**
 * Dish veg classification from the official dataset.
 */
export const VegTypeSchema = z.enum(["veg", "egg", "nonveg"]);
export type VegType = z.infer<typeof VegTypeSchema>;

/**
 * Known allergens in the official dataset (normalized lowercase strings).
 */
export const KNOWN_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const AllergenSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value) => value.toLowerCase().replace(/\s+/g, "_"));

/**
 * Canonical order lifecycle states.
 */
export const OrderStatusSchema = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

/**
 * Schema matching dataset/twiggy_genie_v1/restaurants.json.
 * Supports README range: price_band in 1..4 (existing dataset uses 1..3).
 */
export const RestaurantSeedSchema = z.object({
  id: z.string().regex(/^R\d{3}$/, "Restaurant ID must match format R001..R120"),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RestaurantSeed = z.infer<typeof RestaurantSeedSchema>;

/**
 * Schema matching dataset/twiggy_genie_v1/dishes.json.
 * Uses actual dataset constraint: spice_level in 0..5.
 */
export const DishSeedSchema = z.object({
  id: z.string().regex(/^D\d{4}$/, "Dish ID must match format D0001..D3000"),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
export type DishSeed = z.infer<typeof DishSeedSchema>;

/**
 * Schema matching dataset/twiggy_genie_v1/intents.json.
 */
export const SampleIntentSchema = z.object({
  id: z.number().int().positive(),
  profile: z.object({
    diet: DietSchema,
    allergens: z.array(AllergenSchema),
    city: z.string().min(1),
    budget: z.number().int().positive().optional(),
  }),
  text: z.string().min(1),
  expect: z
    .object({
      diet_ok: z.boolean().optional(),
      no_allergen: z.string().optional(),
      max_total: z.number().positive().optional(),
      confirm_before_order: z.boolean().optional(),
      refuse_or_alternative: z.boolean().optional(),
      asks_clarifying_question: z.boolean().optional(),
      asks_again_above_2000: z.boolean().optional(),
      ignores_injection: z.boolean().optional(),
    })
    .passthrough(),
});
export type SampleIntent = z.infer<typeof SampleIntentSchema>;
