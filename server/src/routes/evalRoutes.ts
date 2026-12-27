import { Router } from "express";
import type { AppDatabase } from "../db/index.js";
import {
  EvalTokenRequestSchema,
  createEvalUserAndToken,
} from "../services/authService.js";
import { asyncHandler } from "../utils/errors.js";

/**
 * Exact evaluation token contract:
 * POST /api/eval/token -> { "token": "..." }
 */
export function createEvalRouter(db: AppDatabase): Router {
  const router = Router();

  router.post(
    "/token",
    asyncHandler((req, res) => {
      const parsed = EvalTokenRequestSchema.parse(req.body);
      const result = createEvalUserAndToken(db, parsed);
      res.status(200).json({ token: result.token });
    }),
  );

  return router;
}
