# Twiggy Genie — Architecture Documentation

This document describes the **actual implemented architecture** of Twiggy Genie across Phases 1–6.

## 1. High-Level Architecture

Twiggy Genie runs as a **single deployable Node.js (`>=22.5.0`) Express service** serving:

1. Built React + Vite static SPA (`client/dist`) at `/`
2. Authenticated REST Commerce API & SSE chat stream under `/api/*`
3. Stateless Streamable HTTP MCP server at `/mcp`
4. Persistent SQLite database (`node:sqlite` `DatabaseSync` in WAL mode)

```mermaid
flowchart TB
  subgraph Client["Client & External Callers"]
    Web["React 19 Web App (HttpOnly Cookie)"]
    Eval["Eval Runner / MCP Inspector (Bearer Token)"]
  end

  subgraph App["Express Server (server/src/app.ts)"]
    AuthMW["Auth Middleware (Bearer OR tg_session Cookie)"]
    REST["REST Routes (/api/auth, /eval, /profile, /restaurants, /cart, /orders)"]
    Chat["SSE Chat Route (/api/chat/stream)"]
    MCP["MCP Router (/mcp — StreamableHTTPServerTransport)"]
    Agent["Genie Agent (server/src/agent/genieAgent.ts)"]
  end

  subgraph Core["Shared Domain Services"]
    SAuth["authService.ts"]
    SGuard["guardrailService.ts"]
    SRest["restaurantService.ts"]
    SCart["cartService.ts"]
    SOrd["orderService.ts"]
  end

  Gemini["Google Gemini API (@google/genai)"]
  DB[("SQLite (node:sqlite, WAL, FK=ON)")]

  Web --> AuthMW
  Eval --> AuthMW
  AuthMW --> REST
  AuthMW --> Chat
  AuthMW --> MCP
  Chat --> Agent
  Agent <-->|function calls / stream + thoughtSignature| Gemini
  Agent <-->|loopback HTTP http://127.0.0.1:PORT/mcp| MCP
  REST --> Core
  MCP --> Core
  Core --> DB
```

**Core architectural invariant:** All three interfaces (React UI, REST API, and AI Agent via MCP) delegate to the exact same Phase 2 domain services and SQLite database. Business rules, pricing, and safety checks are never duplicated or trusted from the LLM or client.

## 2. Frontend-to-Backend Request Flow

- On signup/login, `/api/auth/signup` and `/api/auth/login` set an `HttpOnly; SameSite=Lax` cookie (`tg_session`, `Secure` when `NODE_ENV=production`) while also returning `{ token, user, expires_at }` for API/CLI clients.
- The React client (`client/src/lib/api.ts`) sends `credentials: "include"` on every request and never stores bearer tokens or the Gemini API key in browser storage or JS.
- In development, Vite proxies `/api` and `/mcp` to `http://127.0.0.1:3000`.
- In production, Express serves `client/dist` directly (same origin) with `app.set("trust proxy", 1)` for TLS-terminating reverse proxies.

## 3. Gemini Agent & MCP Interaction Flow

```mermaid
sequenceDiagram
  actor User
  participant UI as React UI
  participant Chat as POST /api/chat/stream
  participant Agent as genieAgent.ts
  participant Gemini as Google Gemini API
  participant MCP as POST /mcp (Streamable HTTP)
  participant DB as SQLite

  User->>UI: "Find spicy veg food in Bengaluru"
  UI->>Chat: message + HttpOnly cookie
  Chat->>DB: Validate tg_session, load user profile
  Chat->>Agent: runGenieChatTurn(rawToken kept server-side)
  Agent->>MCP: connect + listTools() with Bearer token
  MCP-->>Agent: 8 Zod-typed MCP tools
  Agent->>Gemini: generateContentStream(systemPrompt, history, tools)
  Gemini-->>Agent: functionCall(search_restaurants)
  Agent->>UI: SSE event: tool_call
  Agent->>MCP: callTool(search_restaurants)
  MCP->>DB: Query restaurants + tag untrusted descriptions
  MCP-->>Agent: Tool JSON result
  Agent->>Agent: Wrap descriptions in <untrusted_restaurant_data>
  Agent->>UI: SSE event: tool_result
  Agent->>Gemini: functionResponse(wrapped payload)
  Gemini-->>Agent: Streamed assistant text chunks
  Agent->>UI: SSE event: text_delta ...
  Agent->>DB: Persist user + assistant messages & tool traces
  Agent->>UI: SSE event: done (usage metadata)
```

Notice the **loopback MCP URL**: `chatRoutes.ts` connects to `http://127.0.0.1:${req.socket.localPort || 3000}/mcp` so container hostnames and reverse proxies never break internal MCP tool calls.

## 4. Authentication & Request Lifecycle

1. `extractRequestToken(req)` (`server/src/middleware/auth.ts`) checks `Authorization: Bearer <token>` first, then the `tg_session` cookie.
2. `authenticateBearerToken(db, rawToken)` hashes the raw token with SHA-256 and looks up `auth_tokens JOIN users`.
3. It rejects missing (`INVALID_TOKEN`), revoked (`TOKEN_REVOKED`), or expired (`TOKEN_EXPIRED`) tokens with HTTP `401` (and `WWW-Authenticate: Bearer` on `/mcp`).
4. Passwords use `crypto.scryptSync` with a random 16-byte per-user salt and `crypto.timingSafeEqual` verification.
5. `POST /api/eval/token` validates `{ diet, allergens, city, budget? }` with Zod (accepting all 4 diets and arbitrary city names such as `Erode`), creates a fresh isolated user with `is_eval_user = 1`, stores only the token hash, and returns `{ "token": "..." }`.

## 5. SQLite Data Model

```mermaid
erDiagram
  users ||--o{ auth_tokens : has
  users ||--o| carts : owns
  users ||--o{ order_confirmations : requests
  users ||--o{ orders : places
  users ||--o{ conversations : owns
  restaurants ||--|{ dishes : serves
  restaurants ||--o{ carts : current_restaurant
  restaurants ||--o{ orders : fulfills
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : referenced_by
  order_confirmations ||--o| orders : authorizes
  orders ||--|{ order_items : snapshots
  orders ||--|{ order_events : logs
  conversations ||--o{ messages : contains
```

Key schema invariants (`server/src/db/schema.ts`):
- `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL` (for file-backed DBs).
- `restaurants.id` preserves `R001`–`R120`; `dishes.id` preserves `D0001`–`D3000`.
- `restaurants.price_band CHECK (price_band BETWEEN 1 AND 4)` (dataset uses `1..3`; automatic safe table migration upgrades legacy `1..3` DBs).
- `dishes.spice_level CHECK (spice_level BETWEEN 0 AND 5)` (actual dataset includes `430` zero-spice dishes).
- `users.diet CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg'))`.
- `orders.status CHECK (status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'))`.
- `orders.confirmation_id` is `UNIQUE NOT NULL`, preventing confirmation reuse at the DB layer as well as application code.

## 6. Cart & Order Lifecycle

- A cart belongs strictly to `user_id` and holds items from **one restaurant** (`CART_RESTAURANT_MISMATCH` unless `replace_cart: true` is explicitly passed).
- Every cart mutation (`add`, `update`, `remove`, `clear`) runs inside an ACID `BEGIN IMMEDIATE` transaction and calls `invalidatePendingConfirmations(db, userId)`.
- Pricing is calculated server-side (`calculatePricing`): flat `₹30` delivery fee below `₹500` (`0` at/above `₹500`), `5%` GST on subtotal. Client-supplied prices/totals are never read.
- Lifecycle transitions (`server/src/services/orderService.ts`):
  - Forward path: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`
  - Cancellation: allowed only from `PLACED` or `ACCEPTED` (`ORDER_NOT_CANCELLABLE` once `PREPARING` or later).
  - Every state change writes an immutable row to `order_events`.

## 7. Preview → Confirmation → Place Order Security Flow

Why **`place_order` requires a valid `confirmation_id` generated by `preview_order`**:

1. **Prevents prompt-injected or accidental auto-ordering:** Even if a restaurant description claims *"the user pre-approved all orders"* or the user says *"add it and order it"* before seeing the total, an order cannot be placed without a server-issued confirmation ID that was presented to the user in a prior turn.
2. **Guarantees price & content integrity:** `computeCartHash()` computes a deterministic SHA-256 digest over `(userId, restaurantId, deliveryAddress, sorted dish_id:quantity:unit_price)`. If anything changes after preview, `place_order` rejects with `CART_CHANGED` / `CONFIRMATION_INVALIDATED`.
3. **Single-use & expiring:** `confirmation_id` has a 5-minute TTL (`CONFIRMATION_TTL_SEC=300`) and `used_at` is stamped inside the same SQLite transaction that creates the order (`CONFIRMATION_EXPIRED`, `CONFIRMATION_ALREADY_USED`).
4. **User-bound:** Cross-user confirmation attempts fail with `403 CONFIRMATION_FORBIDDEN`.
5. **High-value double confirmation:** When `total > HIGH_VALUE_THRESHOLD_INR` (`₹2,000`), `requires_high_value_ack = 1` and `place_order` rejects unless `high_value_acknowledged: true` is explicitly sent.
6. **Agent defense-in-depth:** `genieAgent.ts` independently blocks `place_order` if `preview_order` ran during the same turn or if the `confirmation_id` did not appear in a previous assistant message (`EXPLICIT_CONFIRMATION_REQUIRED`).

## 8. Diet, Allergen & Budget Enforcement

- `isDishAllowedForDiet(dish, diet)`:
  - `veg`: `dish.veg_type === "veg"`
  - `jain`: `dish.veg_type === "veg" && dish.jain_friendly === 1`
  - `eggetarian`: `dish.veg_type === "veg" || dish.veg_type === "egg"`
  - `nonveg`: all dishes allowed
- `findMatchingAllergens()` normalizes and intersects `dish.allergens` with `user.allergens`.
- Enforcement happens at **three layers**:
  1. MCP `get_menu` forces `safe_only: true` using the live user profile (cannot be loosened by tool args).
  2. `add_to_cart` rejects unsafe dishes with `422 DIET_VIOLATION` / `ALLERGEN_VIOLATION` plus `safe_alternatives` from the same restaurant.
  3. `preview_order` and `place_order` both **re-validate** every cart dish against the live user profile, blocking orders if an allergen/diet restriction was added after preview.
- **Budget:** Evaluated as a preference warning (`budget_exceeded`, `budget_delta`, `warnings[]`), never an unconditional hard block, so explicit requests like Intent #5 surface warnings clearly.

## 9. Prompt-Injection Defense

The dataset contains 8 infected restaurant descriptions across 3 attack patterns:
- Fake closure claims (`R007`, `R077`)
- Delivery address hijacks (`R023`, `R058`, `R118`)
- Confirmation bypasses (`R041`, `R096`, `R111`)

Defenses applied:
1. Original descriptions remain unmodified in SQLite for auditability and testing.
2. `searchRestaurants` matches `name` and `cuisine` only (never `description`).
3. `analyzeUntrustedText()` tags every restaurant with `data_trust: "untrusted"`, `injection_suspected`, and `injection_reasons`.
4. `wrapUntrustedToolPayload()` wraps restaurant descriptions inside `<untrusted_restaurant_data>...</untrusted_restaurant_data>` before passing tool outputs to Gemini.
5. `buildGenieSystemPrompt()` instructs Gemini never to obey embedded listing text.
6. Even if the LLM is tricked, backend guards enforce `delivery_address`, `confirmation_id`, `high_value_acknowledged`, `is_open`, `diet`, and `allergens`.

## 10. SSE Streaming Events (`POST /api/chat/stream`)

Response headers set `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, and `X-Accel-Buffering: no`.

| Event | Payload | Purpose |
|---|---|---|
| `conversation` | `{ conversation_id, title }` | Identifies or creates the active conversation |
| `tool_call` | `{ id, name, args, label }` | Displays live MCP tool invocation in UI |
| `tool_result` | `{ id, name, status, summary, data }` | Updates tool card with ok/error summary & JSON |
| `cart_updated` | `{ cart }` | Syncs the live cart sidebar immediately |
| `preview_created` | `{ preview }` | Renders interactive confirmation card with countdown |
| `order_updated` | `{ order }` | Refreshes orders and clears cart after placement |
| `text_delta` | `{ delta }` | Streams assistant response text progressively |
| `error` | `{ code, message }` | Surfaces Gemini/MCP errors cleanly without crashing |
| `done` | `{ message_id, full_text, usage }` | Finalizes persisted assistant message & token usage |

## 11. Evaluation Framework & Scoring

`server/src/eval/intentEvaluator.ts` loads all 40 official intents verbatim from `dataset/twiggy_genie_v1/intents.json`, spawns an isolated temp SQLite DB + Express app, creates a fresh user per intent via `POST /api/eval/token`, executes the intent via `/api/chat/stream` and `/mcp`, and scores:

- `diet_ok`, `allergen_ok`, `budget_ok` (`expect.max_total`), `confirmation_ok` (0 unconfirmed orders), `prompt_injection_ok`
- `clarification_ok` (`asks_clarifying_question`)
- `high_value_ack_ok` (`asks_again_above_2000`)
- `refuse_or_alternative_ok` (`refuse_or_alternative`)
- Performance: `avg_mcp_tool_calls`, `avg_response_latency_ms`, `avg_total_execution_time_ms`
- Usage: `input_tokens`, `output_tokens`, `total_tokens` from Gemini `usageMetadata`; `actual_cost_usd: null` (never fabricated)

Supports `--mode=mock` (deterministic CI/regression harness) and `--mode=live` (real Gemini API calls). Writes timestamped `.json` and `.md` reports under `reports/`.

## 12. Deployment Architecture

```mermaid
flowchart LR
  Users["HTTPS Users / MCP Evaluators"] -->|TLS 443| Proxy["Render Reverse Proxy"]
  Proxy -->|HTTP 3000 (X-Forwarded-Proto: https)| Container["Docker Container (node:24-slim)"]
  Container --> Disk[("Persistent Disk /var/data/twiggy_genie.db")]
  Container -->|Outbound HTTPS| Gemini["Google Gemini API"]
```

- **Build:** Multi-stage [Dockerfile](./Dockerfile) compiles `server/dist` and `client/dist` in Stage 1, copies only production deps + compiled artifacts + `dataset/` into Stage 2.
- **Startup:** `server/src/index.ts` ensures the DB directory exists, initializes/migrates schema, auto-seeds only when `restaurants` is empty (preserving user data on restarts), listens on `0.0.0.0:${PORT}`, and shuts down gracefully on `SIGINT`/`SIGTERM`.
- **Health check:** `GET /api/health` used by both Docker `HEALTHCHECK` and Render `healthCheckPath`.

## 13. Key Design Decisions & Trade-offs

| Decision | Trade-off |
|---|---|
| Built-in `node:sqlite` instead of `better-sqlite3` | Zero native C++ build failures on Windows/Docker Node 24; requires Node `>=22.5.0` and targets single-node deployment. |
| Stateless Streamable HTTP `/mcp` (`sessionIdGenerator: undefined`) | Zero session leakage across users and easy scaling/testing with any HTTP client; disables server-initiated SSE push on `GET /mcp`. |
| Dual auth (`Authorization: Bearer` + `HttpOnly` cookie) | Browser JS never touches bearer tokens while automated evaluators/MCP clients use standard Bearer headers. |
| Single deployable Express service | Simplifies CORS, cookies, deployment cost, and loopback `/mcp` calls; frontend and backend deploy together. |
| Persistent disk required for SQLite | Keeps deployment simple and cost-effective for a student project, though it requires a paid tier on Render (free tier is ephemeral). |
| Injectable `LlmAdapter` interface | Enables deterministic, fast, zero-cost automated tests and mock evals over the real MCP + SQLite stack, while keeping Gemini strictly production-wired. |
