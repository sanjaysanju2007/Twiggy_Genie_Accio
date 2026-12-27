import { Router } from "express";
import { z } from "zod";
import type { AppDatabase } from "../db/index.js";
import { createRequireAuth } from "../middleware/auth.js";
import {
  addItemToCart,
  clearCart,
  getCart,
  removeItemFromCart,
  updateCartItemQuantity,
} from "../services/cartService.js";
import { AppError, asyncHandler } from "../utils/errors.js";

const AddCartItemSchema = z.object({
  dish_id: z.string().trim().min(1),
  quantity: z.number().int().min(1).max(50).default(1),
  replace_cart: z.boolean().optional(),
});

const UpdateCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

/**
 * Authenticated cart routes. Always scoped to req.user (ignores any client user_id).
 */
export function createCartRouter(db: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.get(
    "/",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      res.json({ cart: getCart(db, req.user) });
    }),
  );

  router.post(
    "/items",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const parsed = AddCartItemSchema.parse(req.body);
      const cart = addItemToCart(db, req.user, parsed);
      res.status(200).json({ cart });
    }),
  );

  router.patch(
    "/items/:dishId",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const parsed = UpdateCartItemSchema.parse(req.body);
      const cart = updateCartItemQuantity(db, req.user, req.params.dishId, parsed.quantity);
      res.json({ cart });
    }),
  );

  router.delete(
    "/items/:dishId",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const cart = removeItemFromCart(db, req.user, req.params.dishId);
      res.json({ cart });
    }),
  );

  router.delete(
    "/",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const cart = clearCart(db, req.user);
      res.json({ cart });
    }),
  );

  return router;
}
