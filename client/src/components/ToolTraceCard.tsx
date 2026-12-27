import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Wrench,
} from "lucide-react";
import type { ToolTrace } from "../types/api";

const FRIENDLY_NAMES: Record<string, string> = {
  search_restaurants: "Search Restaurants",
  get_menu: "Get Safe Menu",
  add_to_cart: "Add to Cart",
  view_cart: "View Live Cart",
  preview_order: "Preview Order",
  place_order: "Place Order",
  track_order: "Track Order",
  cancel_order: "Cancel Order",
};

export function ToolTraceCard({ trace }: { trace: ToolTrace }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="tool-card">
      <button
        type="button"
        className="tool-card-header"
        onClick={() => setExpanded((prev) => !prev)}
      >
        {trace.status === "running" ? (
          <Loader2 size={14} className="spin" color="#f04e18" />
        ) : trace.status === "ok" ? (
          <CheckCircle2 size={14} color="#15803d" />
        ) : (
          <AlertCircle size={14} color="#b91c1c" />
        )}
        <Wrench size={12} color="#675f57" />
        <strong style={{ fontSize: "0.78rem" }}>
          {FRIENDLY_NAMES[trace.name] ?? trace.label ?? trace.name}
        </strong>
        <span className="tool-summary">{trace.summary}</span>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>

      {expanded && (
        <div className="tool-body">
          <div style={{ color: "#675f57", marginBottom: 4 }}>
            <strong>tool:</strong> {trace.name}
          </div>
          <div style={{ marginBottom: 6 }}>
            <strong>args:</strong> {JSON.stringify(trace.args, null, 2)}
          </div>
          {trace.data !== undefined && (
            <div>
              <strong>result:</strong> {JSON.stringify(trace.data, null, 2)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
