import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express, { type Express } from "express";
import type { LlmAdapter } from "./agent/genieAgent.js";
import { REPO_ROOT, getEnv } from "./config/env.js";
import type { AppDatabase } from "./db/index.js";
import { createMcpRouter } from "./mcp/router.js";
import { createAuthRouter } from "./routes/authRoutes.js";
import { createCartRouter } from "./routes/cartRoutes.js";
import { createChatRouter } from "./routes/chatRoutes.js";
import { createEvalRouter } from "./routes/evalRoutes.js";
import { createHealthRouter } from "./routes/healthRoutes.js";
import { createOrderRouter } from "./routes/orderRoutes.js";
import { createProfileRouter } from "./routes/profileRoutes.js";
import { createRestaurantRouter } from "./routes/restaurantRoutes.js";
import { AppError, errorHandler } from "./utils/errors.js";

/**
 * Builds the Express application wired to the supplied SQLite database.
 * Exported as a factory so tests can spin up isolated ephemeral instances
 * with optional mock LLM adapters.
 */
export function createApp(db: AppDatabase, options?: { llmAdapter?: LlmAdapter }): Express {
  const env = getEnv();
  const app = express();

  app.disable("x-powered-by");
  if (env.NODE_ENV === "production") {
    // Required behind TLS-terminating reverse proxies (Render/Railway/Fly/Nginx)
    // so HTTPS cookies, client IPs, and protocol checks work accurately.
    app.set("trust proxy", 1);
  }

  const allowedOrigins = env.CLIENT_ORIGIN.split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: env.NODE_ENV === "production" ? allowedOrigins : true,
      credentials: true,
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
      ],
      exposedHeaders: ["Mcp-Session-Id"],
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  // MCP Streamable HTTP endpoint (authenticated via Bearer token / session on every request)
  app.use("/mcp", createMcpRouter(db));

  // Commerce API, Auth & Streaming Genie Chat Routes
  app.use("/api", createHealthRouter(db));
  app.use("/api/auth", createAuthRouter(db));
  app.use("/api/eval", createEvalRouter(db));
  app.use("/api/profile", createProfileRouter(db));
  app.use("/api/restaurants", createRestaurantRouter(db));
  app.use("/api/cart", createCartRouter(db));
  app.use("/api/orders", createOrderRouter(db));
  app.use("/api/chat", createChatRouter(db, { llmAdapter: options?.llmAdapter }));

  // Unknown API routes return clean JSON 404
  app.use("/api/*", (req, _res, next) => {
    next(new AppError(404, "NOT_FOUND", `Endpoint not found: ${req.method} ${req.originalUrl}`));
  });

  // Single deployable service: serve built React frontend when client/dist exists.
  const clientDistDir = path.join(REPO_ROOT, "client", "dist");
  const indexHtmlPath = path.join(clientDistDir, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(clientDistDir));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api") || req.path.startsWith("/mcp")) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  app.use(errorHandler);
  return app;
}
