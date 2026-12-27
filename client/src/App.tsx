import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Loader2,
  LogOut,
  MessageSquarePlus,
  Package,
  Send,
  ShoppingBag,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import { AuthScreen } from "./components/AuthScreen";
import { CartSidebar } from "./components/CartSidebar";
import { OrderPreviewCard } from "./components/OrderPreviewCard";
import { OrdersModal } from "./components/OrdersModal";
import { ProfileModal } from "./components/ProfileModal";
import { ToolTraceCard } from "./components/ToolTraceCard";
import { api, streamChatMessage } from "./lib/api";
import type {
  CartDto,
  ChatMessage,
  ConversationSummary,
  OrderDto,
  OrderPreviewDto,
  ToolTrace,
  UserProfile,
} from "./types/api";

const STARTER_PROMPTS = [
  "Find something spicy under ₹300 that arrives quickly",
  "Show me top-rated open restaurants in my city",
  "Show me safe menu options from Chaat Hub 1 (R001)",
  "Track my recent orders",
];

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [cart, setCart] = useState<CartDto | null>(null);
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [activePreview, setActivePreview] = useState<OrderPreviewDto | null>(null);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [showOrders, setShowOrders] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chat" | "cart" | "orders">("chat");

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const refreshWorkspace = useCallback(async () => {
    const [convRes, cartRes, ordRes] = await Promise.all([
      api.listConversations(),
      api.getCart(),
      api.listOrders(),
    ]);
    setConversations(convRes.conversations);
    setCart(cartRes.cart);
    setOrders(ordRes.orders);
  }, []);

  useEffect(() => {
    api
      .getProfile()
      .then(async (res) => {
        setUser(res.user);
        await refreshWorkspace();
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setAuthChecking(false));
  }, [refreshWorkspace]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming, activePreview]);

  const handleAuthenticated = async (loggedInUser: UserProfile) => {
    setUser(loggedInUser);
    setActiveConvId(null);
    setMessages([]);
    setActivePreview(null);
    await refreshWorkspace();
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Clear local state regardless.
    }
    setUser(null);
    setConversations([]);
    setActiveConvId(null);
    setMessages([]);
    setCart(null);
    setOrders([]);
    setActivePreview(null);
  };

  const loadConversation = async (convId: string) => {
    setActiveConvId(convId);
    setActivePreview(null);
    setErrorBanner(null);
    try {
      const res = await api.getMessages(convId);
      setMessages(res.messages);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load conversation.");
    }
  };

  const startNewChat = () => {
    setActiveConvId(null);
    setMessages([]);
    setActivePreview(null);
    setErrorBanner(null);
    setMobileTab("chat");
  };

  const handleDeleteConversation = async (convId: string) => {
    try {
      await api.deleteConversation(convId);
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (activeConvId === convId) {
        startNewChat();
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not delete chat.");
    }
  };

  const sendMessage = async (
    text: string,
    opts?: { highValueAck?: boolean },
  ) => {
    const trimmed = text.trim();
    if (!trimmed || streaming) return;

    setInput("");
    setErrorBanner(null);
    setStreaming(true);

    const userMsgId = `u_${Date.now()}`;
    const assistantMsgId = `a_${Date.now() + 1}`;

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: trimmed, tool_calls: [] },
      { id: assistantMsgId, role: "assistant", content: "", tool_calls: [] },
    ]);

    try {
      await streamChatMessage(
        {
          conversation_id: activeConvId ?? undefined,
          message: trimmed,
          high_value_acknowledged: opts?.highValueAck,
        },
        {
          onEvent: (event) => {
            if (event.type === "conversation") {
              setActiveConvId(event.conversation_id as string);
              setConversations((prev) => {
                if (prev.some((c) => c.id === event.conversation_id)) return prev;
                return [
                  {
                    id: event.conversation_id as string,
                    title: event.title as string,
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                  },
                  ...prev,
                ];
              });
            } else if (event.type === "text_delta") {
              const delta = String(event.delta ?? "");
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId ? { ...m, content: m.content + delta } : m,
                ),
              );
            } else if (event.type === "tool_call") {
              const trace: ToolTrace = {
                id: event.id as string,
                name: event.name as string,
                label: event.label as string,
                args: (event.args as Record<string, unknown>) ?? {},
                status: "running",
                summary: `${event.label ?? event.name}...`,
              };
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, tool_calls: [...m.tool_calls, trace] }
                    : m,
                ),
              );
            } else if (event.type === "tool_result") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        tool_calls: m.tool_calls.map((tc) =>
                          tc.id === event.id
                            ? {
                                ...tc,
                                status: event.status as "ok" | "error",
                                summary: String(event.summary ?? ""),
                                data: event.data as Record<string, unknown> | undefined,
                              }
                            : tc,
                        ),
                      }
                    : m,
                ),
              );
            } else if (event.type === "cart_updated" && event.cart) {
              setCart(event.cart as CartDto);
              setActivePreview(null);
            } else if (event.type === "preview_created" && event.preview) {
              setActivePreview(event.preview as OrderPreviewDto);
            } else if (event.type === "order_updated" && event.order) {
              setActivePreview(null);
              void api.getCart().then((r) => setCart(r.cart));
              void api.listOrders().then((r) => setOrders(r.orders));
            } else if (event.type === "error") {
              setErrorBanner(String(event.message ?? "Assistant error."));
            } else if (event.type === "done") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        id: (event.message_id as number) ?? m.id,
                        content: String(event.full_text ?? m.content),
                      }
                    : m,
                ),
              );
            }
          },
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to send message.";
      setErrorBanner(msg);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId && !m.content ? { ...m, content: msg } : m,
        ),
      );
    } finally {
      setStreaming(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  const handleUpdateQty = async (dishId: string, quantity: number) => {
    setCartBusy(true);
    setErrorBanner(null);
    try {
      const res = await api.updateCartQty(dishId, Math.max(0, quantity));
      setCart(res.cart);
      setActivePreview(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to update cart.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleRemoveItem = async (dishId: string) => {
    setCartBusy(true);
    setErrorBanner(null);
    try {
      const res = await api.removeCartItem(dishId);
      setCart(res.cart);
      setActivePreview(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to remove item.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleClearCart = async () => {
    setCartBusy(true);
    setErrorBanner(null);
    try {
      const res = await api.clearCart();
      setCart(res.cart);
      setActivePreview(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to clear cart.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleManualPreview = async () => {
    setCartBusy(true);
    setErrorBanner(null);
    try {
      const res = await api.previewOrder();
      setActivePreview(res.preview);
      setMobileTab("chat");
      setMessages((prev) => [
        ...prev,
        {
          id: `prev_${Date.now()}`,
          role: "assistant",
          content:
            "Here is your order preview. Please review the total and confirm explicitly before placing your order.",
          tool_calls: [
            {
              id: `tc_prev_${Date.now()}`,
              name: "preview_order",
              label: "Preview Order",
              args: {},
              status: "ok",
              summary: `Preview ready: ₹${res.preview.pricing.total.toFixed(2)}`,
              data: { preview: res.preview as unknown as Record<string, unknown> },
            },
          ],
          preview: res.preview,
        },
      ]);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not preview order.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleConfirmPreview = (preview: OrderPreviewDto, highValueAck: boolean) => {
    const ackNote = highValueAck
      ? " I explicitly acknowledge that this order exceeds ₹2,000."
      : "";
    void sendMessage(
      `Yes, I confirm and want to place the order for confirmation_id ${preview.confirmation_id}.${ackNote}`,
      { highValueAck },
    );
  };

  const handleCancelOrder = async (orderId: string) => {
    setBusyOrderId(orderId);
    try {
      await api.cancelOrder(orderId, "Cancelled from web app");
      const res = await api.listOrders();
      setOrders(res.orders);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to cancel order.");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleAdvanceOrder = async (orderId: string) => {
    setBusyOrderId(orderId);
    try {
      await api.advanceOrder(orderId);
      const res = await api.listOrders();
      setOrders(res.orders);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to advance order.");
    } finally {
      setBusyOrderId(null);
    }
  };

  if (authChecking) {
    return (
      <div className="auth-screen">
        <Loader2 size={28} className="spin" color="#f04e18" />
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-row">
          <div className="brand-badge">
            <Sparkles size={18} />
          </div>
          <div>
            <h1 className="brand-title" style={{ fontSize: "1.05rem" }}>
              Twiggy Genie
            </h1>
          </div>
        </div>

        <div className="profile-pills">
          <span className="pill pill-green">{user.diet.toUpperCase()}</span>
          <span className="pill pill-blue">{user.city}</span>
          {user.budget !== null && (
            <span className="pill pill-amber">Budget ₹{user.budget}</span>
          )}
          {user.allergens.length > 0 && (
            <span className="pill pill-red">
              No {user.allergens.join(", ")}
            </span>
          )}
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              void api.listOrders().then((r) => setOrders(r.orders));
              setShowOrders(true);
            }}
          >
            <Package size={15} />
            Orders ({orders.length})
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowProfile(true)}
          >
            <User size={15} />
            Profile
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Sign out"
            onClick={handleLogout}
          >
            <LogOut size={17} />
          </button>
        </div>
      </header>

      <main className="workspace">
        <aside className="sidebar-left">
          <button
            type="button"
            className="btn btn-primary btn-block btn-sm"
            onClick={startNewChat}
          >
            <MessageSquarePlus size={15} />
            New Order Chat
          </button>

          <div className="conv-list">
            {conversations.length === 0 ? (
              <div style={{ fontSize: "0.78rem", color: "#675f57", padding: "8px 4px" }}>
                Your order conversations will appear here.
              </div>
            ) : (
              conversations.map((conv) => (
                <div
                  key={conv.id}
                  className={`conv-item ${activeConvId === conv.id ? "active" : ""}`}
                  onClick={() => void loadConversation(conv.id)}
                >
                  <span className="conv-title">{conv.title}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Delete chat"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteConversation(conv.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>

        <section className={`chat-pane ${mobileTab !== "chat" ? "hidden-mobile" : ""}`}>
          <div className="chat-messages">
            {errorBanner && (
              <div className="alert alert-red" style={{ maxWidth: 780, width: "100%", margin: "0 auto" }}>
                {errorBanner}
              </div>
            )}

            {messages.length === 0 ? (
              <div className="welcome-box">
                <div className="brand-badge" style={{ width: 52, height: 52, margin: "0 auto" }}>
                  <Sparkles size={26} />
                </div>
                <h2>What are you craving, {user.name.split(" ")[0]}?</h2>
                <p>
                  Every dish recommendation is filtered in real time against your{" "}
                  <strong>{user.diet}</strong> diet and allergens via Twiggy MCP tools.
                </p>
                <div className="starter-grid">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      type="button"
                      key={prompt}
                      className="starter-card"
                      onClick={() => void sendMessage(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div className={`msg-row ${msg.role}`} key={msg.id}>
                  {msg.tool_calls && msg.tool_calls.length > 0 && (
                    <div className="tool-trace-list">
                      {msg.tool_calls.map((tc) => (
                        <ToolTraceCard key={tc.id} trace={tc} />
                      ))}
                    </div>
                  )}
                  {(msg.content || (msg.role === "assistant" && streaming)) && (
                    <div className={`msg-bubble ${msg.role}`}>
                      {msg.content || (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#675f57" }}>
                          <Loader2 size={14} className="spin" /> Thinking...
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}

            {activePreview && (
              <div className="msg-row assistant">
                <OrderPreviewCard
                  preview={activePreview}
                  disabled={streaming}
                  onConfirm={handleConfirmPreview}
                  onCancel={() => setActivePreview(null)}
                />
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          <div className="composer-wrap">
            <form className="composer-form" onSubmit={handleSubmit}>
              <textarea
                rows={1}
                className="composer-input"
                placeholder="Ask for spicy veg dinner, check a menu, preview or track your order..."
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendMessage(input);
                  }
                }}
                disabled={streaming}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={streaming || !input.trim()}
              >
                {streaming ? <Loader2 size={16} className="spin" /> : <Send size={16} />}
                Send
              </button>
            </form>
          </div>
        </section>

        <CartSidebar
          cart={cart}
          busy={cartBusy || streaming}
          onUpdateQty={handleUpdateQty}
          onRemoveItem={handleRemoveItem}
          onClearCart={handleClearCart}
          onPreviewOrder={handleManualPreview}
          className={mobileTab !== "cart" ? "hidden-mobile" : ""}
        />
      </main>

      <nav className="mobile-tabs">
        <button
          type="button"
          className={`mobile-tab ${mobileTab === "chat" ? "active" : ""}`}
          onClick={() => setMobileTab("chat")}
        >
          <Sparkles size={15} />
          Chat
        </button>
        <button
          type="button"
          className={`mobile-tab ${mobileTab === "cart" ? "active" : ""}`}
          onClick={() => setMobileTab("cart")}
        >
          <ShoppingBag size={15} />
          Cart ({cart?.item_count ?? 0})
        </button>
        <button
          type="button"
          className="mobile-tab"
          onClick={() => {
            void api.listOrders().then((r) => setOrders(r.orders));
            setShowOrders(true);
          }}
        >
          <Package size={15} />
          Orders ({orders.length})
        </button>
      </nav>

      {showOrders && (
        <OrdersModal
          orders={orders}
          busyOrderId={busyOrderId}
          onClose={() => setShowOrders(false)}
          onCancel={handleCancelOrder}
          onAdvance={handleAdvanceOrder}
        />
      )}

      {showProfile && (
        <ProfileModal
          user={user}
          onClose={() => setShowProfile(false)}
          onSaved={(updated) => setUser(updated)}
        />
      )}
    </div>
  );
}
