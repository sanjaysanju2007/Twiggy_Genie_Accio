import { Router } from "express";
import { z } from "zod";
import type { AppDatabase } from "../db/index.js";
import { createRequireAuth } from "../middleware/auth.js";
import {
  deleteConversation,
  getConversationMessages,
  listConversations,
  runGenieChatTurn,
  type LlmAdapter,
} from "../agent/genieAgent.js";
import { AppError, asyncHandler } from "../utils/errors.js";

const ChatStreamRequestSchema = z.object({
  conversation_id: z.string().trim().min(1).max(80).optional(),
  message: z.string().trim().min(1, "Message cannot be empty.").max(2000),
  high_value_acknowledged: z.boolean().optional(),
});

/**
 * Authenticated multi-turn chat routes streaming Gemini + MCP events via SSE.
 */
export function createChatRouter(
  db: AppDatabase,
  options?: { llmAdapter?: LlmAdapter },
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.get(
    "/conversations",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      res.json({ conversations: listConversations(db, req.user.id) });
    }),
  );

  router.get(
    "/conversations/:id/messages",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      res.json({
        conversation_id: req.params.id,
        messages: getConversationMessages(db, req.user.id, req.params.id),
      });
    }),
  );

  router.delete(
    "/conversations/:id",
    asyncHandler((req, res) => {
      if (!req.user) throw new AppError(401, "AUTH_REQUIRED", "Authentication required.");
      deleteConversation(db, req.user.id, req.params.id);
      res.json({ deleted: true });
    }),
  );

  router.post("/stream", async (req, res) => {
    const user = req.user;
    const rawToken = req.rawToken;
    if (!user || !rawToken) {
      res.status(401).json({
        error: { code: "AUTH_REQUIRED", message: "Authentication required." },
      });
      return;
    }

    let parsed: z.infer<typeof ChatStreamRequestSchema>;
    try {
      parsed = ChatStreamRequestSchema.parse(req.body);
    } catch (err) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: err instanceof Error ? err.message : "Invalid chat request.",
        },
      });
      return;
    }

    // Set Server-Sent Events headers (never cache, disable proxy buffering).
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const sendEvent = (event: { type: string; [key: string]: unknown }): void => {
      if (res.writableEnded) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    // Connect to the server's own /mcp endpoint over local loopback so reverse
    // proxies and container hostnames never break internal MCP tool calls.
    const port = req.socket.localPort || 3000;
    const mcpUrl = `http://127.0.0.1:${port}/mcp`;

    try {
      await runGenieChatTurn({
        db,
        user,
        bearerToken: rawToken,
        mcpUrl,
        conversationId: parsed.conversation_id,
        userMessage: parsed.message,
        explicitHighValueAck: parsed.high_value_acknowledged,
        emit: sendEvent,
        llmAdapter: options?.llmAdapter,
      });
    } catch (err) {
      const code = err instanceof AppError ? err.code : "CHAT_ERROR";
      const message =
        err instanceof Error ? err.message : "Unexpected error during chat turn.";
      sendEvent({ type: "error", code, message });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return router;
}
