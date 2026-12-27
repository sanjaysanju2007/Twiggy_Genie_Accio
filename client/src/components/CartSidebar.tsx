import { AlertTriangle, Clock, ShoppingBag, Trash2 } from "lucide-react";
import type { CartDto } from "../types/api";

interface CartSidebarProps {
  cart: CartDto | null;
  busy: boolean;
  onUpdateQty: (dishId: string, quantity: number) => void;
  onRemoveItem: (dishId: string) => void;
  onClearCart: () => void;
  onPreviewOrder: () => void;
  className?: string;
}

export function CartSidebar({
  cart,
  busy,
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  onPreviewOrder,
  className,
}: CartSidebarProps) {
  const hasItems = Boolean(cart && cart.items.length > 0);

  return (
    <aside className={`sidebar-right ${className ?? ""}`}>
      <div className="panel-header">
        <h3>
          <ShoppingBag size={18} color="#f04e18" />
          Live Cart
          {cart && cart.item_count > 0 && (
            <span className="pill pill-accent">{cart.item_count}</span>
          )}
        </h3>
        {hasItems && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onClearCart}
            disabled={busy}
          >
            Clear
          </button>
        )}
      </div>

      {!hasItems || !cart ? (
        <div
          style={{
            flex: 1,
            display: "grid",
            placeItems: "center",
            textAlign: "center",
            color: "#675f57",
            fontSize: "0.88rem",
            padding: 16,
          }}
        >
          <div>
            <ShoppingBag size={30} style={{ opacity: 0.35, marginBottom: 8 }} />
            <p style={{ margin: 0 }}>Your cart is empty.</p>
            <p style={{ margin: "4px 0 0", fontSize: "0.8rem" }}>
              Ask Twiggy Genie to discover dishes tailored to your diet &amp; allergies.
            </p>
          </div>
        </div>
      ) : (
        <>
          {cart.restaurant && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>
                {cart.restaurant.name}
              </div>
              <div style={{ fontSize: "0.78rem", color: "#675f57" }}>
                {cart.restaurant.cuisine} · {cart.restaurant.city} ·{" "}
                <span style={{ color: cart.restaurant.is_open ? "#15803d" : "#b91c1c" }}>
                  {cart.restaurant.is_open ? "Open" : "Closed"}
                </span>
              </div>
            </div>
          )}

          <div className="cart-body">
            {cart.items.map((item) => (
              <div className="cart-item" key={item.dish_id}>
                <div className="line-row" style={{ alignItems: "flex-start" }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>{item.name}</div>
                    <div style={{ fontSize: "0.74rem", color: "#675f57" }}>
                      {item.dish_id} · ₹{item.unit_price} each ·{" "}
                      {item.jain_friendly ? "Jain" : item.veg_type}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Remove item"
                    onClick={() => onRemoveItem(item.dish_id)}
                    disabled={busy}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>

                <div
                  className="line-row"
                  style={{ marginTop: 8, alignItems: "center" }}
                >
                  <div className="qty-controls">
                    <button
                      type="button"
                      className="qty-btn"
                      onClick={() => onUpdateQty(item.dish_id, item.quantity - 1)}
                      disabled={busy}
                    >
                      −
                    </button>
                    <span style={{ fontSize: "0.84rem", minWidth: 18, textAlign: "center" }}>
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      className="qty-btn"
                      onClick={() => onUpdateQty(item.dish_id, item.quantity + 1)}
                      disabled={busy}
                    >
                      +
                    </button>
                  </div>
                  <strong>₹{item.line_total.toFixed(2)}</strong>
                </div>
              </div>
            ))}
          </div>

          <div className="cart-footer">
            <div className="line-row">
              <span>Subtotal</span>
              <span>₹{cart.pricing.subtotal.toFixed(2)}</span>
            </div>
            <div className="line-row">
              <span>Delivery fee</span>
              <span>
                {cart.pricing.delivery_fee === 0
                  ? "FREE"
                  : `₹${cart.pricing.delivery_fee.toFixed(2)}`}
              </span>
            </div>
            <div className="line-row">
              <span>Tax (GST)</span>
              <span>₹{cart.pricing.tax.toFixed(2)}</span>
            </div>
            <div className="line-row total">
              <span>Total</span>
              <span>₹{cart.pricing.total.toFixed(2)}</span>
            </div>

            {cart.eta && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: "0.76rem",
                  color: "#675f57",
                  marginTop: 4,
                }}
              >
                <Clock size={12} />
                ETA: {cart.eta.eta_minutes} min{" "}
                {cart.eta.eta_is_estimate ? "(estimate)" : ""}
              </div>
            )}

            {cart.budget_evaluation.warnings.map((w, idx) => (
              <div
                key={idx}
                className={`alert ${
                  w.toLowerCase().includes("high-value") ? "alert-red" : "alert-amber"
                }`}
                style={{ margin: "6px 0 0" }}
              >
                <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                <span>{w}</span>
              </div>
            ))}

            <button
              type="button"
              className="btn btn-primary btn-block"
              style={{ marginTop: 10 }}
              disabled={busy}
              onClick={onPreviewOrder}
            >
              Preview Order
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
