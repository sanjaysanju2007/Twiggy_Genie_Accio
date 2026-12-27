import crypto from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import { getEnv } from "../config/env.js";
import type { AppDatabase } from "../db/index.js";
import type { PublicUser } from "../services/authService.js";
import { AppError } from "../utils/errors.js";
import {
  connectAuthenticatedMcp,
  mcpToolsToGeminiDeclarations,
  wrapUntrustedToolPayload,
  type GeminiFunctionDeclaration,
} from "./mcpClient.js";
import { buildGenieSystemPrompt } from "./systemPrompt.js";

export type AgentEvent =
  | { type: "conversation"; conversation_id: string; title: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown>; label: string }
  | {
      type: "tool_result";
      id: string;
      name: string;
      status: "ok" | "error";
      summary: string;
      data?: Record<string, unknown>;
    }
  | { type: "cart_updated"; cart: Record<string, unknown> }
  | { type: "preview_created"; preview: Record<string, unknown> }
  | { type: "order_updated"; order: Record<string, unknown> }
  | { type: "error"; code: string; message: string }
  | {
      type: "done";
      message_id: number;
      full_text: string;
      usage?: { input_tokens: number; output_tokens: number; total_tokens: number };
    };

export interface ToolTraceRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: "ok" | "error";
  summary: string;
  data?: Record<string, unknown>;
}

export interface ConversationMessageRow {
  id: number;
  conversation_id: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  tool_calls_json: string | null;
  created_at: string;
}

export interface LlmFunctionCall {
  name: string;
  args: Record<string, unknown>;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export interface LlmTurnResult {
  text: string;
  functionCalls: LlmFunctionCall[];
  /** Preserves raw Gemini candidate parts (including thoughtSignature for Gemini 3.x). */
  rawModelParts?: Array<Record<string, unknown>>;
  usage?: TokenUsage;
}

export interface LlmContentPart {
  role: "user" | "model";
  parts: Array<
    | { text: string }
    | { functionCall: { name: string; args: Record<string, unknown> } }
    | { functionResponse: { name: string; response: Record<string, unknown> } }
    | Record<string, unknown>
  >;
}

/**
 * Abstract LLM turn generator so production uses Google Gemini while automated
 * tests can inject deterministic mock responses (no paid API key required).
 */
export interface LlmAdapter {
  generateTurn(input: {
    systemInstruction: string;
    contents: LlmContentPart[];
    tools: GeminiFunctionDeclaration[];
    onTextDelta: (delta: string) => void;
  }): Promise<LlmTurnResult>;
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searching restaurants",
  get_menu: "Fetching safe menu",
  add_to_cart: "Adding to cart",
  view_cart: "Checking live cart",
  preview_order: "Generating order preview",
  place_order: "Placing confirmed order",
  track_order: "Tracking order status",
  cancel_order: "Cancelling order",
};

/**
 * Production Google Gemini adapter using the official `@google/genai` SDK.
 */
export function createGeminiAdapter(apiKey: string, model: string): LlmAdapter {
  const ai = new GoogleGenAI({ apiKey });

  return {
    async generateTurn({ systemInstruction, contents, tools, onTextDelta }) {
      const stream = await ai.models.generateContentStream({
        model,
        contents: contents as any,
        config: {
          systemInstruction,
          temperature: 0.2,
          tools: tools.length > 0 ? [{ functionDeclarations: tools as any }] : undefined,
        },
      });

      let fullText = "";
      const functionCalls: LlmFunctionCall[] = [];
      const rawModelParts: Array<Record<string, unknown>> = [];
      let usage: TokenUsage | undefined;

      for await (const chunk of stream) {
        const chunkText = chunk.text;
        if (chunkText) {
          fullText += chunkText;
          onTextDelta(chunkText);
        }
        const candidateParts = chunk.candidates?.[0]?.content?.parts;
        if (Array.isArray(candidateParts)) {
          for (const part of candidateParts) {
            rawModelParts.push(part as Record<string, unknown>);
          }
        }
        if (Array.isArray(chunk.functionCalls)) {
          for (const fc of chunk.functionCalls) {
            if (fc.name) {
              functionCalls.push({
                name: fc.name,
                args: (fc.args as Record<string, unknown> | undefined) ?? {},
              });
            }
          }
        }
        const meta = (chunk as { usageMetadata?: Record<string, number> }).usageMetadata;
        if (meta) {
          usage = {
            input_tokens: meta.promptTokenCount ?? 0,
            output_tokens: meta.candidatesTokenCount ?? 0,
            total_tokens: meta.totalTokenCount ?? 0,
          };
        }
      }

      return { text: fullText, functionCalls, rawModelParts, usage };
    },
  };
}

/**
 * Creates or returns a user-scoped conversation in SQLite.
 */
export function ensureConversation(
  db: AppDatabase,
  userId: number,
  conversationId: string | undefined,
  firstMessage: string,
): { id: string; title: string } {
  if (conversationId) {
    const existing = db
      .prepare("SELECT id, title, user_id FROM conversations WHERE id = ?")
      .get(conversationId) as { id: string; title: string; user_id: number } | undefined;

    if (!existing || existing.user_id !== userId) {
      throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    }
    return { id: existing.id, title: existing.title };
  }

  const newId = `conv_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const cleanTitle = firstMessage.trim().slice(0, 60) || "New order chat";
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO conversations (id, user_id, title, created_at, updated_at)
     VALUES (@id, @user_id, @title, @now, @now)`,
  ).run({ id: newId, user_id: userId, title: cleanTitle, now });

  return { id: newId, title: cleanTitle };
}

export function listConversations(
  db: AppDatabase,
  userId: number,
): Array<{ id: string; title: string; created_at: string; updated_at: string }> {
  return db
    .prepare(
      `SELECT id, title, created_at, updated_at
       FROM conversations WHERE user_id = ?
       ORDER BY updated_at DESC, created_at DESC`,
    )
    .all(userId) as unknown as Array<{
    id: string;
    title: string;
    created_at: string;
    updated_at: string;
  }>;
}

export function getConversationMessages(
  db: AppDatabase,
  userId: number,
  conversationId: string,
): Array<{
  id: number;
  role: string;
  content: string;
  tool_calls: ToolTraceRecord[];
  created_at: string;
}> {
  const conv = db
    .prepare("SELECT id, user_id FROM conversations WHERE id = ?")
    .get(conversationId) as { id: string; user_id: number } | undefined;

  if (!conv || conv.user_id !== userId) {
    throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
  }

  const rows = db
    .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC")
    .all(conversationId) as unknown as ConversationMessageRow[];

  return rows.map((row) => {
    let toolCalls: ToolTraceRecord[] = [];
    if (row.tool_calls_json) {
      try {
        toolCalls = JSON.parse(row.tool_calls_json) as ToolTraceRecord[];
      } catch {
        toolCalls = [];
      }
    }
    return {
      id: row.id,
      role: row.role,
      content: row.content,
      tool_calls: toolCalls,
      created_at: row.created_at,
    };
  });
}

export function deleteConversation(
  db: AppDatabase,
  userId: number,
  conversationId: string,
): void {
  const conv = db
    .prepare("SELECT id, user_id FROM conversations WHERE id = ?")
    .get(conversationId) as { id: string; user_id: number } | undefined;

  if (!conv || conv.user_id !== userId) {
    throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
  }

  db.prepare("DELETE FROM conversations WHERE id = ?").run(conversationId);
}

function summarizeToolResult(
  name: string,
  status: "ok" | "error",
  data: Record<string, unknown>,
): string {
  if (status === "error") {
    const err = data.error as { message?: string; code?: string } | undefined;
    return err?.message ?? err?.code ?? "Tool execution failed.";
  }

  switch (name) {
    case "search_restaurants": {
      const count = Array.isArray(data.restaurants) ? data.restaurants.length : 0;
      const city = typeof data.applied_city === "string" ? data.applied_city : "all cities";
      return `Found ${count} restaurant(s) in ${city}.`;
    }
    case "get_menu": {
      const dishes = Array.isArray(data.dishes) ? data.dishes.length : 0;
      const filtered = typeof data.filtered_out_count === "number" ? data.filtered_out_count : 0;
      const rest = data.restaurant as { name?: string } | undefined;
      return `${dishes} safe dish(es) from ${rest?.name ?? "restaurant"} (${filtered} filtered out).`;
    }
    case "add_to_cart": {
      const cart = data.cart as { item_count?: number; pricing?: { total?: number } } | undefined;
      return `Cart now has ${cart?.item_count ?? 0} item(s) — ₹${(cart?.pricing?.total ?? 0).toFixed(2)}.`;
    }
    case "view_cart": {
      const cart = data.cart as { item_count?: number; pricing?: { total?: number } } | undefined;
      if (!cart || !cart.item_count) return "Your cart is currently empty.";
      return `${cart.item_count} item(s) — ₹${(cart.pricing?.total ?? 0).toFixed(2)}.`;
    }
    case "preview_order": {
      const p = data.preview as { pricing?: { total?: number }; expires_in_seconds?: number } | undefined;
      return `Preview ready: ₹${(p?.pricing?.total ?? 0).toFixed(2)} (expires in ${p?.expires_in_seconds ?? 300}s).`;
    }
    case "place_order": {
      const o = data.order as { id?: string; status?: string; pricing?: { total?: number } } | undefined;
      return `Order ${o?.id ?? ""} ${o?.status ?? "PLACED"} — ₹${(o?.pricing?.total ?? 0).toFixed(2)}.`;
    }
    case "track_order": {
      if (data.order) {
        const o = data.order as { id?: string; status?: string };
        return `Order ${o.id ?? ""} is ${o.status ?? "unknown"}.`;
      }
      const list = Array.isArray(data.orders) ? data.orders.length : 0;
      return `Found ${list} order(s).`;
    }
    case "cancel_order": {
      const o = data.order as { id?: string; status?: string } | undefined;
      return `Order ${o?.id ?? ""} is now ${o?.status ?? "CANCELLED"}.`;
    }
    default:
      return "Completed.";
  }
}

function parseToolJsonText(result: any): Record<string, unknown> {
  const block = Array.isArray(result?.content)
    ? result.content.find((c: any) => c.type === "text")
    : undefined;
  if (!block || typeof block.text !== "string") {
    return {};
  }
  try {
    return JSON.parse(block.text) as Record<string, unknown>;
  } catch {
    return { raw: block.text };
  }
}

/**
 * Checks whether the immediately preceding assistant turn in this conversation
 * already showed a `preview_order` result (defense-in-depth so the LLM can
 * never silently call `place_order` in the same turn as `preview_order`).
 */
function hasPriorConfirmationId(
  history: ConversationMessageRow[],
  confirmationId: string,
): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.role !== "assistant" || !msg.tool_calls_json) continue;
    try {
      const traces = JSON.parse(msg.tool_calls_json) as ToolTraceRecord[];
      for (const tr of traces) {
        if (tr.name === "preview_order" && tr.status === "ok") {
          const preview = tr.data?.preview as { confirmation_id?: string } | undefined;
          if (preview?.confirmation_id === confirmationId) {
            return true;
          }
        }
      }
    } catch {
      // Ignore malformed trace JSON.
    }
  }
  return false;
}

const MAX_TOOL_ITERATIONS = 8;

/**
 * Runs one multi-turn Gemini + MCP agent turn, streaming structured SSE events.
 * Always calls the real `/mcp` endpoint using the caller's Bearer token.
 */
export async function runGenieChatTurn(input: {
  db: AppDatabase;
  user: PublicUser;
  bearerToken: string;
  mcpUrl: string;
  conversationId?: string;
  userMessage: string;
  explicitHighValueAck?: boolean;
  emit: (event: AgentEvent) => void;
  llmAdapter?: LlmAdapter;
}): Promise<{
  conversationId: string;
  fullText: string;
  toolTraces: ToolTraceRecord[];
  usage: TokenUsage;
}> {
  const { db, user, bearerToken, mcpUrl, userMessage, emit } = input;
  const env = getEnv();

  const conv = ensureConversation(db, user.id, input.conversationId, userMessage);
  emit({ type: "conversation", conversation_id: conv.id, title: conv.title });

  // Load prior conversation history BEFORE inserting the current user message.
  const priorHistory = db
    .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC")
    .all(conv.id) as unknown as ConversationMessageRow[];

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO messages (conversation_id, role, content, created_at)
     VALUES (@conversation_id, 'user', @content, @now)`,
  ).run({ conversation_id: conv.id, content: userMessage, now });
  db.prepare("UPDATE conversations SET updated_at = @now WHERE id = @id").run({
    id: conv.id,
    now,
  });

  // Resolve LLM adapter (fail cleanly if GEMINI_API_KEY is missing in live mode).
  let adapter = input.llmAdapter;
  if (!adapter) {
    if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY === "your_gemini_api_key_here") {
      const msg =
        "GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in .env to enable the Gemini AI assistant.";
      emit({ type: "error", code: "GEMINI_NOT_CONFIGURED", message: msg });
      db.prepare(
        `INSERT INTO messages (conversation_id, role, content, created_at)
         VALUES (@conversation_id, 'assistant', @content, @now)`,
      ).run({ conversation_id: conv.id, content: msg, now: new Date().toISOString() });
      return {
        conversationId: conv.id,
        fullText: msg,
        toolTraces: [],
        usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      };
    }
    adapter = createGeminiAdapter(env.GEMINI_API_KEY, env.GEMINI_MODEL);
  }

  let mcpSession: Awaited<ReturnType<typeof connectAuthenticatedMcp>>;
  try {
    mcpSession = await connectAuthenticatedMcp(mcpUrl, bearerToken);
  } catch (err) {
    const msg = `Failed to connect to Twiggy MCP server: ${err instanceof Error ? err.message : "unknown error"}`;
    emit({ type: "error", code: "MCP_CONNECTION_FAILED", message: msg });
    return {
      conversationId: conv.id,
      fullText: msg,
      toolTraces: [],
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    };
  }

  const toolTraces: ToolTraceRecord[] = [];
  let assembledText = "";
  let previewGeneratedThisTurn = false;
  const totalUsage: TokenUsage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

  try {
    const declarations = mcpToolsToGeminiDeclarations(mcpSession.tools);
    const systemInstruction = buildGenieSystemPrompt(user);

    // Build Gemini multi-turn contents including concise summaries of prior tool calls.
    const contents: LlmContentPart[] = [];
    for (const row of priorHistory.slice(-20)) {
      if (row.role === "user") {
        contents.push({ role: "user", parts: [{ text: row.content }] });
      } else if (row.role === "assistant") {
        let contextText = row.content;
        if (row.tool_calls_json) {
          try {
            const traces = JSON.parse(row.tool_calls_json) as ToolTraceRecord[];
            const metaNotes = traces
              .filter((t) => t.name === "preview_order" && t.status === "ok" && t.data?.preview)
              .map((t) => {
                const p = t.data!.preview as { confirmation_id?: string; pricing?: { total?: number } };
                return `[Prior preview shown to user: confirmation_id=${p.confirmation_id}, total=₹${p.pricing?.total}]`;
              });
            if (metaNotes.length > 0) {
              contextText = `${contextText}\n${metaNotes.join("\n")}`.trim();
            }
          } catch {
            // Ignore malformed traces.
          }
        }
        if (contextText) {
          contents.push({ role: "model", parts: [{ text: contextText }] });
        }
      }
    }
    contents.push({ role: "user", parts: [{ text: userMessage }] });

    for (let step = 0; step < MAX_TOOL_ITERATIONS; step++) {
      let turnResult: LlmTurnResult;
      try {
        turnResult = await adapter.generateTurn({
          systemInstruction,
          contents,
          tools: declarations,
          onTextDelta: (delta) => {
            assembledText += delta;
            emit({ type: "text_delta", delta });
          },
        });
      } catch (err) {
        const msg = `Gemini API request failed: ${err instanceof Error ? err.message : "unknown error"}`;
        emit({ type: "error", code: "GEMINI_ERROR", message: msg });
        if (!assembledText) assembledText = msg;
        break;
      }

      if (turnResult.usage) {
        totalUsage.input_tokens += turnResult.usage.input_tokens;
        totalUsage.output_tokens += turnResult.usage.output_tokens;
        totalUsage.total_tokens += turnResult.usage.total_tokens;
      }

      if (turnResult.functionCalls.length === 0) {
        break;
      }

      // Preserve exact model parts (including Gemini 3.x thoughtSignature) when available.
      contents.push({
        role: "model",
        parts:
          turnResult.rawModelParts && turnResult.rawModelParts.length > 0
            ? turnResult.rawModelParts
            : [
                ...(turnResult.text ? [{ text: turnResult.text }] : []),
                ...turnResult.functionCalls.map((fc) => ({
                  functionCall: { name: fc.name, args: fc.args },
                })),
              ],
      });

      const functionResponseParts: LlmContentPart["parts"] = [];

      for (const fc of turnResult.functionCalls) {
        const callId = `tc_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
        const callArgs: Record<string, unknown> = { ...(fc.args ?? {}) };

        emit({
          type: "tool_call",
          id: callId,
          name: fc.name,
          args: callArgs,
          label: TOOL_LABELS[fc.name] ?? fc.name,
        });

        // Defense-in-depth guard: NEVER allow place_order in the same turn that
        // preview_order ran, OR for a confirmation_id not previously shown to the user.
        if (fc.name === "place_order") {
          const confId =
            typeof callArgs.confirmation_id === "string" ? callArgs.confirmation_id.trim() : "";

          if (previewGeneratedThisTurn || !confId || !hasPriorConfirmationId(priorHistory, confId)) {
            const blockedData = {
              error: {
                code: "EXPLICIT_CONFIRMATION_REQUIRED",
                message:
                  "Blocked automatic placement: show the latest order preview to the user and wait for explicit confirmation in a subsequent message before calling place_order.",
              },
            };
            const summary = blockedData.error.message;
            toolTraces.push({ id: callId, name: fc.name, args: callArgs, status: "error", summary, data: blockedData });
            emit({ type: "tool_result", id: callId, name: fc.name, status: "error", summary, data: blockedData });
            functionResponseParts.push({
              functionResponse: { name: fc.name, response: blockedData },
            });
            continue;
          }

          // Pass explicit UI high-value acknowledgement checkbox flag only when the user actually checked it.
          if (input.explicitHighValueAck === true) {
            callArgs.high_value_acknowledged = true;
          }
        }

        try {
          const mcpResult = await mcpSession.client.callTool({
            name: fc.name,
            arguments: callArgs,
          });
          const data = parseToolJsonText(mcpResult);
          const status: "ok" | "error" = mcpResult.isError ? "error" : "ok";
          const summary = summarizeToolResult(fc.name, status, data);

          toolTraces.push({ id: callId, name: fc.name, args: callArgs, status, summary, data });
          emit({ type: "tool_result", id: callId, name: fc.name, status, summary, data });

          if (status === "ok") {
            if ((fc.name === "add_to_cart" || fc.name === "view_cart") && data.cart) {
              emit({ type: "cart_updated", cart: data.cart as Record<string, unknown> });
            } else if (fc.name === "preview_order" && data.preview) {
              previewGeneratedThisTurn = true;
              emit({ type: "preview_created", preview: data.preview as Record<string, unknown> });
            } else if ((fc.name === "place_order" || fc.name === "cancel_order") && data.order) {
              emit({ type: "order_updated", order: data.order as Record<string, unknown> });
            }
          }

          const payloadForLlm = status === "ok" ? wrapUntrustedToolPayload(fc.name, data) : data;
          functionResponseParts.push({
            functionResponse: { name: fc.name, response: payloadForLlm },
          });
        } catch (err) {
          const errData = {
            error: {
              code: "MCP_TOOL_FAILED",
              message: err instanceof Error ? err.message : "MCP tool call failed.",
            },
          };
          const summary = errData.error.message;
          toolTraces.push({ id: callId, name: fc.name, args: callArgs, status: "error", summary, data: errData });
          emit({ type: "tool_result", id: callId, name: fc.name, status: "error", summary, data: errData });
          functionResponseParts.push({
            functionResponse: { name: fc.name, response: errData },
          });
        }
      }

      contents.push({ role: "user", parts: functionResponseParts });
    }
  } finally {
    await mcpSession.close();
  }

  const finalText =
    assembledText.trim() || "I processed your request using the Twiggy tools above.";

  const insertMsg = db
    .prepare(
      `INSERT INTO messages (conversation_id, role, content, tool_calls_json, created_at)
       VALUES (@conversation_id, 'assistant', @content, @tool_calls_json, @now)`,
    )
    .run({
      conversation_id: conv.id,
      content: finalText,
      tool_calls_json: toolTraces.length > 0 ? JSON.stringify(toolTraces) : null,
      now: new Date().toISOString(),
    });

  db.prepare("UPDATE conversations SET updated_at = @now WHERE id = @id").run({
    id: conv.id,
    now: new Date().toISOString(),
  });

  emit({
    type: "done",
    message_id: Number(insertMsg.lastInsertRowid),
    full_text: finalText,
    usage: totalUsage,
  });
  return { conversationId: conv.id, fullText: finalText, toolTraces, usage: totalUsage };
}
