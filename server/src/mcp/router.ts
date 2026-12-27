import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type NextFunction, type Request, type Response } from "express";
import type { AppDatabase } from "../db/index.js";
import { createRequireAuth } from "../middleware/auth.js";
import { createTwiggyMcpServer } from "./server.js";

/**
 * Mounts the stateless Streamable HTTP MCP endpoint at `/mcp`.
 *
 * Security model:
 * - Every HTTP request (POST/GET/DELETE) requires a valid Authorization: Bearer <token>.
 * - A fresh, user-scoped McpServer + StreamableHTTPServerTransport is created per POST
 *   request so state/context can never leak across users.
 * - Responses are JSON-RPC via Streamable HTTP (`enableJsonResponse: true`), which
 *   is supported by both official MCP SDK clients, MCP Inspector, and direct HTTP tests.
 */
export function createMcpRouter(db: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  // Add WWW-Authenticate header on auth failures for standards-compliant MCP clients.
  router.use((req: Request, res: Response, next: NextFunction) => {
    requireAuth(req, res, (err?: unknown) => {
      if (err) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-genie-mcp"');
        next(err);
        return;
      }
      next();
    });
  });

  router.post("/", async (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-genie-mcp"');
      res.status(401).json({
        error: {
          code: "AUTH_REQUIRED",
          message: "Bearer token authentication is required for /mcp.",
        },
      });
      return;
    }

    const server = createTwiggyMcpServer(db, user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        next(err);
      } else {
        console.error("MCP request error after headers sent:", err);
      }
    }
  });

  // In stateless Streamable HTTP mode, GET (standalone SSE) and DELETE (session end)
  // are not used and return 405 with Allow: POST per MCP spec.
  const methodNotAllowed = (_req: Request, res: Response): void => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed. Use POST /mcp for stateless Streamable HTTP requests.",
      },
      id: null,
    });
  };

  router.get("/", methodNotAllowed);
  router.delete("/", methodNotAllowed);

  return router;
}
