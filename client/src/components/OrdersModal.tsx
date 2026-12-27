import { X } from "lucide-react";
import { ORDER_LIFECYCLE, type OrderDto } from "../types/api";

interface OrdersModalProps {
  orders: OrderDto[];
  busyOrderId: string | null;
  onClose: () => void;
  onCancel: (orderId: string) => void;
  onAdvance: (orderId: string) => void;
}

export function OrdersModal({
  orders,
  busyOrderId,
  onClose,
  onCancel,
  onAdvance,
}: OrdersModalProps) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h3>Your Orders ({orders.length})</h3>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {orders.length === 0 ? (
          <p style={{ color: "#675f57", fontSize: "0.9rem" }}>
            No orders placed yet. Chat with Twiggy Genie to place your first order!
          </p>
        ) : (
          orders.map((order) => {
            const currentIdx = ORDER_LIFECYCLE.indexOf(
              order.status as (typeof ORDER_LIFECYCLE)[number],
            );
            const isCancelled = order.status === "CANCELLED";
            const isDelivered = order.status === "DELIVERED";

            return (
              <div className="order-card" key={order.id}>
                <div className="line-row" style={{ alignItems: "center" }}>
                  <div>
                    <strong>{order.id}</strong>
                    <div style={{ fontSize: "0.8rem", color: "#675f57" }}>
                      {order.restaurant_name} · {order.restaurant_city}
                    </div>
                  </div>
                  <span
                    className={`pill ${
                      isCancelled
                        ? "pill-red"
                        : isDelivered
                          ? "pill-green"
                          : "pill-accent"
                    }`}
                  >
                    {order.status}
                  </span>
                </div>

                {!isCancelled && (
                  <div className="lifecycle-bar">
                    {ORDER_LIFECYCLE.map((step, idx) => (
                      <div
                        key={step}
                        className={`lifecycle-step ${
                          idx < currentIdx
                            ? "done"
                            : idx === currentIdx
                              ? "current"
                              : ""
                        }`}
                      >
                        {step.replace(/_/g, " ")}
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ fontSize: "0.82rem", margin: "8px 0" }}>
                  {order.items.map((i) => (
                    <div className="line-row" key={i.dish_id}>
                      <span>
                        {i.quantity} × {i.name}
                      </span>
                      <span>₹{i.line_total.toFixed(2)}</span>
                    </div>
                  ))}
                  <div className="line-row total" style={{ fontSize: "0.9rem" }}>
                    <span>Total</span>
                    <span>₹{order.pricing.total.toFixed(2)}</span>
                  </div>
                </div>

                <div
                  style={{
                    fontSize: "0.75rem",
                    color: "#675f57",
                    marginBottom: 8,
                  }}
                >
                  {order.timeline.map((ev, i) => (
                    <div key={i}>
                      • <strong>{ev.to_status}</strong> — {ev.note ?? "Updated"}
                    </div>
                  ))}
                </div>

                <div style={{ display: "flex", gap: 8 }}>
                  {!isCancelled && !isDelivered && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busyOrderId === order.id}
                      onClick={() => onAdvance(order.id)}
                    >
                      Advance Status (Demo)
                    </button>
                  )}
                  {order.cancellable && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busyOrderId === order.id}
                      onClick={() => onCancel(order.id)}
                    >
                      Cancel Order
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
