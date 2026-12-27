import { Router } from "express";
import type { AppDatabase } from "../db/index.js";

/**
 * Health check route reporting live database counts.
 */
export function createHealthRouter(db: AppDatabase): Router {
  const router = Router();

  router.get("/health", (_req, res) => {
    const restaurants = (
      db.prepare("SELECT COUNT(*) as c FROM restaurants").get() as { c: number }
    ).c;
    const dishes = (
      db.prepare("SELECT COUNT(*) as c FROM dishes").get() as { c: number }
    ).c;

    res.json({
      status: "ok",
      service: "twiggy-genie-api",
      phase: 2,
      database: {
        restaurants,
        dishes,
      },
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
