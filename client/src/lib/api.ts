import type {
  CartDto,
  ChatMessage,
  ConversationSummary,
  Diet,
  OrderDto,
  OrderPreviewDto,
  UserProfile,
} from "../types/api";

/**
 * Typed HTTP client using HttpOnly cookie sessions (`credentials: "include"`).
 * Neither the Gemini API key nor the bearer token is exposed to browser JS.
 */
async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(path, {
    ...options,
    credentials: "include",
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  signup: (payload: {
    name: string;
    email: string;
    password: string;
    diet: Diet;
    allergens: string[];
    city: string;
    budget?: number | null;
    default_address?: string | null;
  }) => apiFetch<{ user: UserProfile }>("/api/auth/signup", { method: "POST", body: JSON.stringify(payload) }),

  login: (payload: { email: string; password: string }) =>
    apiFetch<{ user: UserProfile }>("/api/auth/login", { method: "POST", body: JSON.stringify(payload) }),

  logout: () => apiFetch<{ message: string }>("/api/auth/logout", { method: "POST" }),

  getProfile: () => apiFetch<{ user: UserProfile }>("/api/profile"),

  updateProfile: (payload: Partial<Omit<UserProfile, "id" | "email">>) =>
    apiFetch<{ user: UserProfile }>("/api/profile", { method: "PATCH", body: JSON.stringify(payload) }),

  getCart: () => apiFetch<{ cart: CartDto }>("/api/cart"),

  updateCartQty: (dishId: string, quantity: number) =>
    apiFetch<{ cart: CartDto }>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: "PATCH",
      body: JSON.stringify({ quantity }),
    }),

  removeCartItem: (dishId: string) =>
    apiFetch<{ cart: CartDto }>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: "DELETE",
    }),

  clearCart: () => apiFetch<{ cart: CartDto }>("/api/cart", { method: "DELETE" }),

  previewOrder: (delivery_address?: string) =>
    apiFetch<{ preview: OrderPreviewDto }>("/api/orders/preview", {
      method: "POST",
      body: JSON.stringify(delivery_address ? { delivery_address } : {}),
    }),

  listOrders: () => apiFetch<{ orders: OrderDto[] }>("/api/orders"),

  cancelOrder: (orderId: string, reason?: string) =>
    apiFetch<{ order: OrderDto }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  advanceOrder: (orderId: string) =>
    apiFetch<{ order: OrderDto }>(`/api/orders/${encodeURIComponent(orderId)}/advance`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  listConversations: () => apiFetch<{ conversations: ConversationSummary[] }>("/api/chat/conversations"),

  getMessages: (convId: string) =>
    apiFetch<{ messages: ChatMessage[] }>(`/api/chat/conversations/${encodeURIComponent(convId)}/messages`),

  deleteConversation: (convId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/chat/conversations/${encodeURIComponent(convId)}`, {
      method: "DELETE",
    }),
};

export interface StreamEventHandlers {
  onEvent: (event: Record<string, any>) => void;
}

/**
 * Streams chat messages and live MCP tool traces over Server-Sent Events (SSE).
 */
export async function streamChatMessage(
  payload: {
    conversation_id?: string;
    message: string;
    high_value_acknowledged?: boolean;
  },
  handlers: StreamEventHandlers,
): Promise<void> {
  const res = await fetch("/api/chat/stream", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok || !res.body) {
    const errBody = (await res.json().catch(() => ({}))) as Record<string, any>;
    throw new Error(errBody?.error?.message ?? `Chat stream failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";

    for (const chunk of chunks) {
      const lines = chunk.split("\n");
      let dataStr = "";
      for (const line of lines) {
        if (line.startsWith("data:")) {
          dataStr += line.slice(5).trim();
        }
      }
      if (!dataStr) continue;
      try {
        handlers.onEvent(JSON.parse(dataStr) as Record<string, any>);
      } catch {
        // Ignore malformed SSE fragment.
      }
    }
  }
}
