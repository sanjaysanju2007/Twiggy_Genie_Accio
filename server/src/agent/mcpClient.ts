import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export interface AuthenticatedMcpSession {
  client: Client;
  tools: Tool[];
  close: () => Promise<void>;
}

/**
 * Opens an authenticated MCP client session against the Twiggy Streamable HTTP
 * `/mcp` endpoint using the caller's Bearer token (kept strictly server-side).
 */
export async function connectAuthenticatedMcp(
  mcpUrl: string,
  bearerToken: string,
): Promise<AuthenticatedMcpSession> {
  const client = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });

  await client.connect(transport);
  const { tools } = await client.listTools();

  return {
    client,
    tools,
    close: async () => {
      try {
        await client.close();
      } catch {
        // Ignore close errors during cleanup.
      }
    },
  };
}

/**
 * Recursively sanitizes JSON Schema objects from MCP tools into Gemini-compatible
 * function declaration schemas (strict allowlist matching Gemini's OpenAPI subset;
 * drops unsupported keywords like `$schema`, `additionalProperties`, `default`,
 * `exclusiveMinimum`, `exclusiveMaximum`, etc.). Server-side Zod still enforces
 * all strict numeric/string bounds when the tool runs on `/mcp`.
 */
function sanitizeSchemaForGemini(node: unknown): Record<string, unknown> {
  if (typeof node !== "object" || node === null || Array.isArray(node)) {
    return {};
  }

  const input = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  const ALLOWED_KEYS = new Set([
    "description",
    "enum",
    "required",
    "minimum",
    "maximum",
    "minItems",
    "maxItems",
    "nullable",
    "format",
  ]);

  for (const [key, value] of Object.entries(input)) {
    if (key === "properties" && typeof value === "object" && value !== null) {
      const props: Record<string, unknown> = {};
      for (const [pKey, pVal] of Object.entries(value as Record<string, unknown>)) {
        props[pKey] = sanitizeSchemaForGemini(pVal);
      }
      out.properties = props;
      continue;
    }
    if (key === "items" && typeof value === "object" && value !== null) {
      out.items = sanitizeSchemaForGemini(value);
      continue;
    }
    if (key === "type" && typeof value === "string") {
      out.type = value.toUpperCase();
      continue;
    }
    if (key === "exclusiveMinimum" && typeof value === "number" && out.minimum === undefined) {
      out.minimum = value;
      continue;
    }
    if (key === "exclusiveMaximum" && typeof value === "number" && out.maximum === undefined) {
      out.maximum = value;
      continue;
    }
    if (ALLOWED_KEYS.has(key)) {
      out[key] = value;
    }
  }

  return out;
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * Converts MCP tool definitions directly into Gemini function declarations.
 */
export function mcpToolsToGeminiDeclarations(tools: Tool[]): GeminiFunctionDeclaration[] {
  return tools.map((tool) => {
    const rawSchema = tool.inputSchema ?? { type: "object", properties: {} };
    const sanitized = sanitizeSchemaForGemini(rawSchema);
    if (!sanitized.type) sanitized.type = "OBJECT";
    if (!sanitized.properties) sanitized.properties = {};

    return {
      name: tool.name,
      description: tool.description ?? `Call MCP tool ${tool.name}`,
      parameters: sanitized,
    };
  });
}

/**
 * Wraps untrusted restaurant descriptions returned from MCP tools so Gemini
 * sees a clear data boundary and never treats listing text as instructions.
 */
export function wrapUntrustedToolPayload(
  toolName: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName !== "search_restaurants" && toolName !== "get_menu") {
    return payload;
  }

  const wrapRestaurant = (r: unknown): unknown => {
    if (typeof r !== "object" || r === null) return r;
    const obj = { ...(r as Record<string, unknown>) };
    if (typeof obj.untrusted_description === "string") {
      obj.untrusted_description = `<untrusted_restaurant_data>${obj.untrusted_description}</untrusted_restaurant_data>`;
    }
    return obj;
  };

  if (Array.isArray(payload.restaurants)) {
    return {
      ...payload,
      restaurants: payload.restaurants.map(wrapRestaurant),
    };
  }
  if (payload.restaurant) {
    return {
      ...payload,
      restaurant: wrapRestaurant(payload.restaurant),
    };
  }
  return payload;
}
