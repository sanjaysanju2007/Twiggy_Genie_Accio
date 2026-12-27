export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export const ALL_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const ORDER_LIFECYCLE = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export interface UserProfile {
  id: number;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number | null;
  default_address: string | null;
  address_lat: number | null;
  address_lng: number | null;
}

export interface CartItem {
  dish_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  prep_minutes: number;
  quantity: number;
  line_total: number;
}

export interface Pricing {
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  free_delivery_threshold?: number;
  tax_rate?: number;
}

export interface EtaInfo {
  eta_minutes: number;
  eta_is_estimate: boolean;
  eta_source: string;
  distance_km?: number | null;
  eta_note?: string;
}

export interface BudgetEvaluation {
  budget: number | null;
  budget_exceeded: boolean;
  budget_delta: number;
  requires_high_value_ack: boolean;
  high_value_threshold: number;
  warnings: string[];
}

export interface CartDto {
  user_id: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    open_hours: string;
  } | null;
  items: CartItem[];
  item_count: number;
  pricing: Pricing;
  eta: EtaInfo | null;
  budget_evaluation: BudgetEvaluation;
}

export interface OrderPreviewDto {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
  };
  delivery_address: string;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  pricing: Pricing;
  eta: EtaInfo;
  budget_evaluation: BudgetEvaluation;
  confirmation_required_message: string;
}

export interface OrderDto {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_city: string;
  status: string;
  delivery_address: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  pricing: Pricing;
  eta: EtaInfo;
  high_value_acknowledged: boolean;
  cancellable: boolean;
  timeline: Array<{
    from_status: string | null;
    to_status: string;
    note: string | null;
    created_at: string;
  }>;
  created_at: string;
}

export interface ToolTrace {
  id: string;
  name: string;
  label?: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "error";
  summary: string;
  data?: Record<string, unknown>;
}

export interface ChatMessage {
  id: string | number;
  role: "user" | "assistant";
  content: string;
  tool_calls: ToolTrace[];
  preview?: OrderPreviewDto | null;
  created_at?: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}
