import { Router } from "express";
import type { AppDatabase } from "../db/index.js";
import { createRequireAuth } from "../middleware/auth.js";
import {
  UpdateProfileSchema,
  getUserProfile,
  updateUserProfile,
} from "../services/authService.js";
import { AppError, asyncHandler } from "../utils/errors.js";

/**
 * Authenticated user profile routes. Always scoped to req.user.id.
 */
export function createProfileRouter(db: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.get(
    "/",
    requireAuth,
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      const profile = getUserProfile(db, req.user.id);
      res.json({ user: profile });
    }),
  );

  const handleUpdate = asyncHandler((req, res) => {
    if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
    const parsed = UpdateProfileSchema.parse(req.body);
    const updated = updateUserProfile(db, req.user.id, parsed);
    res.json({ user: updated });
  });

  router.patch("/", requireAuth, handleUpdate);
  router.put("/", requireAuth, handleUpdate);

  return router;
}
