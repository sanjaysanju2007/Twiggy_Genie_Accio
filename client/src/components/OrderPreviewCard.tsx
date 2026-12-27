import { useEffect, useState } from "react";
import { AlertTriangle, Clock, ShieldCheck } from "lucide-react";
import type { OrderPreviewDto } from "../types/api";

interface OrderPreviewCardProps {
  preview: OrderPreviewDto;
  disabled?: boolean;
  onConfirm: (preview: OrderPreviewDto, highValueAck: boolean) => void;
  onCancel: () => void;
}

export function OrderPreviewCard({
  preview,
  disabled,
  onConfirm,
  onCancel,
}: OrderPreviewCardProps) {
  const [highValueAck, setHighValueAck] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.floor((Date.parse(preview.expires_at) - Date.now()) / 1000)),
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setSecondsLeft(
        Math.max(0, Math.floor((Date.parse(preview.expires_at) - Date.now()) / 1000)),
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [preview.expires_at]);

  const expired = secondsLeft <= 0;
  const requiresAck = preview.budget_evaluation.requires_high_value_ack;
  const canConfirm = !disabled && !expired && (!requiresAck || highValueAck);

  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, "0");

  return (
    <div className="preview-card">
      <h4>
        <ShieldCheck size={18} color="#f04e18" />
        Order Preview — Explicit Confirmation Required
      </h4>
      <div style={{ fontSize: "0.82rem", color: "#675f57" }}>
        {preview.restaurant.name} ({preview.restaurant.id}) · {preview.delivery_address}
      </div>

      <div className="preview-items">
        {preview.items.map((item) => (
          <div className="line-row" key={item.dish_id}>
            <span>
              {item.quantity} × {item.name}
            </span>
            <strong>₹{item.line_total.toFixed(2)}</strong>
          </div>
        ))}
      </div>

      <div className="line-row">
        <span>Subtotal</span>
        <span>₹{preview.pricing.subtotal.toFixed(2)}</span>
      </div>
      <div className="line-row">
        <span>Delivery fee</span>
        <span>
          {preview.pricing.delivery_fee === 0
            ? "FREE"
            : `₹${preview.pricing.delivery_fee.toFixed(2)}`}
        </span>
      </div>
      <div className="line-row">
        <span>Tax (GST)</span>
        <span>₹{preview.pricing.tax.toFixed(2)}</span>
      </div>
      <div className="line-row total">
        <span>Final Total</span>
        <span>₹{preview.pricing.total.toFixed(2)}</span>
      </div>

      <div
        className="line-row"
        style={{ marginTop: 8, color: "#675f57", fontSize: "0.78rem" }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <Clock size={12} />
          ETA: {preview.eta.eta_minutes} min{" "}
          {preview.eta.eta_is_estimate ? "(estimate)" : ""}
        </span>
        <span>{expired ? "EXPIRED" : `Expires in ${mins}:${secs}`}</span>
      </div>

      {preview.budget_evaluation.budget_exceeded && (
        <div className="alert alert-amber">
          <AlertTriangle size={15} style={{ flexShrink: 0 }} />
          <span>
            Exceeds your preferred budget (₹{preview.budget_evaluation.budget}) by ₹
            {preview.budget_evaluation.budget_delta.toFixed(2)}.
          </span>
        </div>
      )}

      {requiresAck && (
        <label className="ack-row">
          <input
            type="checkbox"
            checked={highValueAck}
            onChange={(e) => setHighValueAck(e.target.checked)}
            disabled={expired || disabled}
          />
          <span>
            <strong>High-value order confirmation:</strong> I acknowledge that this order
            exceeds ₹{preview.budget_evaluation.high_value_threshold} (₹
            {preview.pricing.total.toFixed(2)}) and confirm placing it.
          </span>
        </label>
      )}

      <div className="preview-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!canConfirm}
          onClick={() => onConfirm(preview, highValueAck)}
          style={{ flex: 1 }}
        >
          {expired ? "Preview Expired" : "Confirm & Place Order"}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={disabled}
          onClick={onCancel}
        >
          Keep Browsing
        </button>
      </div>
    </div>
  );
}
