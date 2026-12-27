import { Router } from "express";
import { z } from "zod";
import type { AppDatabase } from "../db/index.js";
import { createRequireAuth } from "../middleware/auth.js";
import {
  advanceOrderStatus,
  cancelOrder,
  getOrderById,
  listOrders,
  placeOrder,
  previewOrder,
} from "../services/orderService.js";
import { AppError, asyncHandler } from "../utils/errors.js";

const PreviewOrderSchema = z
  .object({
    delivery_address: z.string().trim().min(1).max(300).optional(),
    address_lat: z.number().min(-90).max(90).optional(),
    address_lng: z.number().min(-180).max(180).optional(),
  })
  .optional()
  .default({});

const PlaceOrderSchema = z.object({
  confirmation_id: z.string().trim().min(1, "confirmation_id from preview is required."),
  high_value_acknowledged: z.boolean().optional(),
});

const CancelOrderSchema = z
  .object({
    reason: z.string().trim().max(300).optional(),
  })
  .optional()
  .default({});

const AdvanceOrderSchema = z
  .object({
    note: z.string().trim().max(300).optional(),
  })
  .optional()
  .default({});

/**
 * Authenticated order preview, placement, listing, tracking, cancellation,
 * and lifecycle advancement routes.
 */
export function createOrderRouter(db: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.post(
    "/preview",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const parsed = PreviewOrderSchema.parse(req.body ?? {});
      const preview = previewOrder(db, req.user, parsed);
      res.status(200).json({ preview });
    }),
  );

  router.post(
    "/",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const parsed = PlaceOrderSchema.parse(req.body);
      const order = placeOrder(db, req.user, parsed);
      res.status(201).json({ order });
    }),
  );

  router.get(
    "/",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const orders = listOrders(db, req.user);
      res.json({ orders });
    }),
  );

  router.get(
    "/:id",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const order = getOrderById(db, req.user, req.params.id);
      res.json({ order });
    }),
  );

  router.post(
    "/:id/cancel",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const parsed = CancelOrderSchema.parse(req.body ?? {});
      const order = cancelOrder(db, req.user, req.params.id, parsed.reason);
      res.json({ order });
    }),
  );

  router.post(
    "/:id/advance",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const parsed = AdvanceOrderSchema.parse(req.body ?? {});
      const order = advanceOrderStatus(db, req.user, req.params.id, parsed.note);
      res.json({ order });
    }),
  );

  return router;
}
