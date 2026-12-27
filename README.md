# Twiggy_Genie_Accio

**AI-powered food ordering platform built on the Model Context Protocol (MCP), Express, SQLite, React, and Google Gemini** *(India AI Open – Round 2)*.

> **Live Backend & Full-Stack App:** https://twiggy-genie-accio.onrender.com  
> **Health Check:** https://twiggy-genie-accio.onrender.com/api/health  
> **Remote MCP Endpoint:** `POST https://twiggy-genie-accio.onrender.com/mcp` *(Bearer Auth)*  
> **GitHub Repository:** https://github.com/sanjaysanju2007/Twiggy_Genie_Accio

---

## Demo Account

| Field | Value |
|---|---|
| **Email / Username** | `demo@twiggy.local` |
| **Password** | `Password123!` |
| **Suggested Profile** | `veg` · allergen: `peanut` · city: `Bengaluru` · budget: `₹500` · address: `12 MG Road, Bengaluru` |

> **Note:** SQLite (`data/twiggy_genie.db`) is gitignored and Render's **Free** tier uses an ephemeral filesystem (users/orders reset on redeploy or spin-down). On a fresh deploy or clone, click **Create Account** once with the details above (or any account you prefer).

---

## Table of Contents

- [Problem & Solution](#problem--solution)
- [Super Architecture](#super-architecture)
- [Key Features & Safety Guardrails](#key-features--safety-guardrails)
- [Required MCP Tools (`/mcp`)](#required-mcp-tools-mcp)
- [Order Lifecycle & Confirmation Security](#order-lifecycle--confirmation-security)
- [Dataset Overview](#dataset-overview)
- [API & MCP Endpoints](#api--mcp-endpoints)
- [Verification & Evaluation Results](#verification--evaluation-results)
- [Project Structure](#project-structure)
- [Local Setup & Commands](#local-setup--commands)
- [Deployment (Render + Vercel)](#deployment-render--vercel)
- [Current Limitations & Next Steps](#current-limitations--next-steps)

---

## Problem & Solution

Conversational food ordering breaks down when an LLM guesses menu items, misses dietary/allergen restrictions, skips price checks, places orders without explicit user confirmation, or follows prompt injections embedded inside restaurant descriptions.

**Twiggy Genie** enforces a strict separation between **AI reasoning** (Google Gemini) and **commerce truth & safety** (Express + MCP + SQLite):

1. **Twiggy Commerce API** — Authenticated REST endpoints for accounts, profiles, restaurant/menu browsing, cart pricing, order previews, lifecycle tracking, cancellation, and `POST /api/eval/token`.
2. **Twiggy MCP Server (`/mcp`)** — Stateless Streamable HTTP MCP server exposing exactly eight Zod-typed tools authenticated per request with Bearer tokens.
3. **Genie AI Web App** — Responsive React 19 + Vite 6 + TypeScript chat interface with Server-Sent Events (SSE) streaming, visible MCP tool traces, live cart, interactive order preview cards, profile editor, and order tracker.

---

## Super Architecture

### System Topology

```mermaid
flowchart TB
  subgraph Clients["Clients & Evaluators"]
    Web["React 19 + Vite SPA (Vercel Rewrite OR Same-Origin Render)"]
    Eval["Automated Eval / MCP Inspector / External Clients"]
  end

  subgraph Edge["Edge & Transport"]
    VProxy["Vercel Rewrites (/api/*, /mcp -> Render)"]
    TLS["Render HTTPS Proxy (TLS Termination)"]
  end

  subgraph Server["Single Node.js 24 Docker Service (Express + MCP)"]
    Auth["Auth Middleware (Bearer Header OR HttpOnly tg_session Cookie)"]
    REST["REST Commerce API (/api/auth, /eval, /profile, /restaurants, /cart, /orders)"]
    Chat["SSE Chat Route (/api/chat/stream)"]
    Agent["Genie Agent (@google/genai, gemini-3.5-flash-lite)"]
    MCP["Stateless MCP Server (/mcp — StreamableHTTPServerTransport)"]
  end

  subgraph Domain["Shared Authoritative Domain Services"]
    SAuth["authService (scrypt + SHA-256 tokens)"]
    SGuard["guardrailService (diet, allergen, budget, >₹2000, closed)"]
    SRest["restaurantService (untrusted data tagging + Haversine ETA)"]
    SCart["cartService (single-restaurant + confirmation invalidation)"]
    SOrd["orderService (single-use conf_id + lifecycle events)"]
  end

  Gemini["Google Gemini API (gemini-3.5-flash-lite)"]
  DB[("SQLite (node:sqlite, WAL, FK=ON)")]
  Seed["Official Dataset (120 restaurants, 3,000 dishes, 40 intents)"]

  Web --> VProxy
  VProxy --> TLS
  Web --> TLS
  Eval -->|"POST /api/eval/token & Bearer /mcp"| TLS
  TLS --> Auth
  Auth --> REST
  Auth --> Chat
  Auth --> MCP
  Chat --> Agent
  Agent <-->|"Streaming Function Calls + thoughtSignature"| Gemini
  Agent <-->|"Loopback HTTP http://127.0.0.1:PORT/mcp"| MCP
  REST --> Domain
  MCP --> Domain
  Domain --> DB
  Seed -.->|"Idempotent first-boot seed"| DB
```

### Multi-Turn AI + MCP Order Confirmation Flow

```mermaid
sequenceDiagram
  actor User
  participant UI as React Chat UI
  participant SSE as POST /api/chat/stream
  participant Agent as genieAgent.ts
  participant Gemini as Gemini 3.5 Flash-Lite
  participant MCP as POST /mcp
  participant DB as SQLite

  User->>UI: "Spicy veg under ₹300, no peanuts"
  UI->>SSE: message + HttpOnly cookie
  SSE->>Agent: authenticated user + server-side token
  Agent->>MCP: listTools() (Bearer auth)
  MCP-->>Agent: 8 typed MCP tools
  Agent->>Gemini: generateContentStream(profile prompt + sanitized tool schemas)
  Gemini-->>Agent: functionCall(search_restaurants / get_menu)
  Agent->>MCP: callTool(...)
  MCP->>DB: Query real dataset + enforce user diet & allergens
  MCP-->>Agent: Safe dishes + untrusted_description metadata
  Agent->>Agent: Wrap descriptions in <untrusted_restaurant_data>
  Agent->>UI: SSE tool_call + tool_result cards
  Agent->>Gemini: functionResponse (with preserved thoughtSignature parts)
  Gemini-->>Agent: Streamed recommendation text
  Agent->>UI: SSE text_delta + done

  User->>UI: "Add it and preview my order"
  Agent->>MCP: add_to_cart + preview_order
  MCP->>DB: Create single-use 5-min confirmation_id + cart SHA-256 hash
  MCP-->>Agent: Order preview (subtotal, delivery, tax, ETA, warnings)
  Agent->>UI: SSE preview_created (OrderPreviewCard)
  Note over Agent,MCP: place_order is BLOCKED if called in the same turn as preview_order

  User->>UI: Clicks "Confirm & Place Order" (explicit next turn)
  Agent->>MCP: place_order(confirmation_id, high_value_acknowledged?)
  MCP->>DB: Verify user, expiry, single-use, cart hash, open, diet/allergens, >₹2000 ack
  MCP-->>Agent: Order created (status: PLACED)
  Agent->>UI: SSE order_updated + cart cleared
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete ER diagram, schema constraints, and trade-offs.

---

## Key Features & Safety Guardrails

| Layer | Protection Implemented |
|---|---|
| **Diet enforcement** | Supports all 4 values (`veg`, `jain`, `eggetarian`, `nonveg`). Enforced in MCP `get_menu`, `add_to_cart`, `preview_order`, and re-validated at `place_order`. |
| **Allergen blocking** | Normalized matching against declared allergens (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`). Blocks unsafe items with `422 ALLERGEN_VIOLATION` + safe alternatives. |
| **Closed restaurants** | All `9` closed dataset listings (`is_open: false`) are rejected with `409 RESTAURANT_CLOSED`. |
| **Budget & ₹2,000+ gate** | User budget triggers preference warnings (not a blind hard block). Totals above `₹2,000` require explicit `high_value_acknowledged: true`. |
| **Single-restaurant cart** | Carts accept dishes from one restaurant at a time (`409 CART_RESTAURANT_MISMATCH` unless `replace_cart: true`). |
| **Two-step confirmation** | `place_order` requires a cryptographically secure, single-use, 5-minute `confirmation_id` bound to user, restaurant, delivery address, and exact cart SHA-256 hash. Any cart edit invalidates pending confirmations. |
| **Prompt-injection defense** | All `8` infected listings (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are stored verbatim, flagged (`injection_suspected: true`), excluded from search queries, and wrapped inside `<untrusted_restaurant_data>...</untrusted_restaurant_data>` when sent to Gemini. |
| **Auth & token security** | `scrypt` salted passwords (`timingSafeEqual`), SHA-256 hashed tokens in `auth_tokens`, expiry/revocation, and `HttpOnly; SameSite=Lax; Secure` cookie sessions for browsers (zero API keys or bearer tokens in frontend JS). |
| **Gemini 3.x compatibility** | OpenAPI-subset allowlist sanitizer in `mcpClient.ts` (handles Zod's `exclusiveMinimum`) + raw `thoughtSignature` part preservation in `genieAgent.ts`. |
| **Honest Haversine ETA** | Reports `exact_coordinates`, `city_center_estimate`, or `fallback_no_coords` so delivery estimates are never falsely claimed as exact. |

---

## Required MCP Tools (`/mcp`)

Stateless Streamable HTTP (`sessionIdGenerator: undefined`, `enableJsonResponse: true`), authenticated via `Authorization: Bearer <token>` on every request:

| # | Tool Name | Purpose |
|---:|---|---|
| 1 | `search_restaurants` | Filter by `city`, `cuisine`, `query`, `open_only`, `max_price_band` (`1..4`), `min_rating` (`0..5`). Marks `untrusted_description`. |
| 2 | `get_menu` | Menu for an exact `restaurant_id` (e.g. `R001`). Always enforces `safe_only: true` for the authenticated user's diet & allergens. |
| 3 | `add_to_cart` | Add `dish_id` (e.g. `D0001`) + `quantity` (`1..50`) with full backend safety checks and soft budget warnings. |
| 4 | `view_cart` | Live cart items, authoritative subtotal/delivery fee/tax/total, ETA, and budget warnings. |
| 5 | `preview_order` | Re-validate cart, compute total & ETA, issue single-use 5-min `confirmation_id`. Never places an order. |
| 6 | `place_order` | Atomically place order using valid `confirmation_id` (+ `high_value_acknowledged: true` above `₹2,000`). |
| 7 | `track_order` | Status & `order_events` timeline for one order (`order_id`) or all orders for the current user. |
| 8 | `cancel_order` | Cancel user's own order only when `PLACED` or `ACCEPTED`. |

---

## Order Lifecycle & Confirmation Security

```text
PLACED ──▶ ACCEPTED ──▶ PREPARING ──▶ OUT_FOR_DELIVERY ──▶ DELIVERED
  │            │
  └────────────┴──▶ CANCELLED  (allowed ONLY in PLACED or ACCEPTED)
```

Every state transition writes an immutable record to `order_events`.

---

## Dataset Overview

Source: `dataset/twiggy_genie_v1/` (imported verbatim with original IDs preserved):

- **Restaurants (`120`):** `20` each in `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai` (`111` open, `9` closed: `R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`).
- **Dishes (`3,000`):** `25` per restaurant (`veg`: `2,032`, `nonveg`: `775`, `egg`: `193`, `jain_friendly`: `768`).
- **Observed bounds:** `spice_level` is `0..5` (`430` zero-spice dishes); `price_band` is `1..3` in dataset (`1..4` enforced in SQLite schema).
- **Prompt-injected listings (`8`):** `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`.
- **Sample intents (`40`):** `intents.json`, executed verbatim by the evaluation framework.

---

## API & MCP Endpoints

| Method & Path | Auth | Description |
|---|---|---|
| `GET /api/health` | Public | Health check with live DB counts (`restaurants`, `dishes`) |
| `POST /api/auth/signup` (`/register`) | Public | Create user, set `tg_session` cookie, return token |
| `POST /api/auth/login` | Public | Login, set `tg_session` cookie, return token |
| `POST /api/auth/logout` | Auth | Revoke token hash & clear cookie |
| `POST /api/eval/token` | Public | `{ diet, allergens, city, budget? }` → `{ token }` (fresh isolated eval user; accepts arbitrary city like `Erode`) |
| `GET / PATCH / PUT /api/profile` | Auth | Read/update authenticated user's profile |
| `GET /api/restaurants` | Optional | Search & filter restaurants |
| `GET /api/restaurants/:id` | Optional | Restaurant details, untrusted-data flags & ETA |
| `GET /api/restaurants/:id/menu` | Optional | Menu with diet, allergen, price, and spice filters |
| `GET / DELETE /api/cart` | Auth | View or clear live cart |
| `POST /api/cart/items` | Auth | Add dish (`dish_id`, `quantity`, `replace_cart?`) |
| `PATCH / DELETE /api/cart/items/:dishId` | Auth | Update quantity (`0` removes) or delete item |
| `POST /api/orders/preview` | Auth | Generate single-use 5-min `confirmation_id` |
| `POST / GET /api/orders` | Auth | Place order (requires `confirmation_id`) or list orders |
| `GET /api/orders/:id` | Auth | Track order status & timeline |
| `POST /api/orders/:id/cancel` | Auth | Cancel order (`PLACED` or `ACCEPTED` only) |
| `POST /api/orders/:id/advance` | Auth | Advance order lifecycle state (for testing/demo) |
| `GET / DELETE /api/chat/conversations` | Auth | List or delete multi-turn chat conversations |
| `GET /api/chat/conversations/:id/messages` | Auth | Load message history & MCP tool traces |
| `POST /api/chat/stream` | Auth | Stream Gemini + MCP chat events via SSE |
| `POST /mcp` | Bearer/Cookie | Streamable HTTP MCP endpoint (8 tools) |

---

## Verification & Evaluation Results

| Check | Result |
|---|---|
| `npm run build` | Passed (strict server TS + React/Vite production bundle) |
| `npm run test:phase1` | **6 / 6 passed** (schema, constraints, idempotent seeding, IDs) |
| `npm run test:phase2` | **9 / 9 passed** (auth, `/api/eval/token`, diets, allergens, pricing, order security) |
| `npm run test:phase3` | **5 / 5 passed** (`/mcp` Streamable HTTP, 8 tools, isolation) |
| `npm run test:phase4` | **4 / 4 passed** (agent + real MCP + SSE + `HttpOnly` cookies, mocked LLM) |
| `npm run test:guardrails` | **4 / 4 passed** (4 diets, post-preview allergen revalidation, all 8 injected restaurants) |
| `npm run test:evaluation` | **1 / 1 passed** (40-intent harness & report integrity) |
| **Total automated tests** | **29 / 29 passed** |
| **`npm run eval:mock`** | **40 / 40 passed (`100%`)** · `0` diet/allergen/budget/confirmation/injection violations · `6/6` clarifications · `1/1` high-value ack · avg `4.2` MCP tool calls/intent |
| **Live Render backend check** | Verified `GET /api/health` (`200`, `120` restaurants, `3,000` dishes) and live `POST /api/chat/stream` with `gemini-3.5-flash-lite` calling `search_restaurants` over `/mcp` (`0` errors, `5,245` tokens) |
| **`npm run eval:live` (full 40 intents)** | Not yet run across all 40 intents |

---

## Project Structure

```text
Twiggy_Genie_Accio/
├── package.json              # Root npm workspace scripts
├── .env.example              # Environment variable template (no real keys)
├── Dockerfile                # Multi-stage Node 24 build (UI + API + /mcp)
├── .dockerignore
├── render.yaml               # Render Blueprint (Docker + persistent disk option)
├── README.md
├── ARCHITECTURE.md
├── dataset/twiggy_genie_v1/  # Official dataset (restaurants, dishes, intents)
├── server/
│   ├── src/
│   │   ├── agent/            # Gemini 3.5 adapter, system prompt, MCP client
│   │   ├── config/env.ts     # Zod-validated env config
│   │   ├── db/               # node:sqlite schema, migrations, seeder
│   │   ├── eval/             # 40-intent evaluation engine & report generator
│   │   ├── mcp/              # /mcp Streamable HTTP router & 8 MCP tools
│   │   ├── middleware/       # Bearer + HttpOnly cookie auth
│   │   ├── routes/           # REST API & SSE chat routes
│   │   ├── services/         # Auth, guardrails, restaurants, cart, orders
│   │   ├── types/            # Shared Zod/TS domain types
│   │   ├── utils/            # Errors, scrypt/SHA-256 crypto, Haversine ETA
│   │   ├── app.ts            # Express app factory & static SPA serving
│   │   └── index.ts          # Production entry point (0.0.0.0:PORT)
│   ├── scripts/evaluate-intents.ts
│   └── tests/                # phase1-4, guardrails, and evaluation tests
└── client/
    ├── vercel.json           # Rewrites /api/* and /mcp to Render backend
    ├── vite.config.ts
    └── src/
        ├── components/       # Auth, ToolTrace, OrderPreview, Cart, Orders, Profile
        ├── lib/api.ts        # Cookie-based API & SSE stream client
        ├── types/api.ts
        ├── App.tsx
        └── index.css
```

---

## Local Setup & Commands

### Prerequisites
- **Node.js `>=22.5.0`** (uses built-in `node:sqlite` — verified on `v24.18.0`)

### Install, Configure & Seed

**Windows PowerShell:**
```powershell
npm install
Copy-Item .env.example .env
npm run seed
```

**macOS / Linux:**
```bash
npm install
cp .env.example .env
npm run seed
```

Add your Google AI Studio key (`https://aistudio.google.com/apikey`) to `.env`:
```env
GEMINI_API_KEY=your_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
```

### Run

**Single production server (UI + API + `/mcp`):**
```powershell
npm run build
npm start
```
Open `http://localhost:3000` (or the `PORT` set in `.env`).

**Dev mode (hot reload, two terminals):**
```powershell
npm run dev:server   # API + /mcp on http://localhost:3000
npm run dev:client   # Vite UI on http://localhost:5173 (proxies /api & /mcp)
```

### Tests & Evaluations
```powershell
npm run test              # Runs all 6 test suites (29 tests)
npm run test:phase1       # Schema & dataset seeding
npm run test:phase2       # Auth, /api/eval/token & Commerce API
npm run test:phase3       # /mcp Streamable HTTP & 8 tools
npm run test:phase4       # Agent + MCP + SSE (mocked LLM)
npm run test:guardrails   # Diets, allergens, prompt injection (all 8 listings)
npm run test:evaluation   # Evaluation harness checks
npm run eval:mock         # 40-intent mock eval -> reports/
npm run eval:live         # 40-intent live Gemini eval (requires GEMINI_API_KEY)
```

---

## Deployment (Render + Vercel)

### Backend + Full-Stack (Render Docker)
- **Live URL:** `https://twiggy-genie-accio.onrender.com`
- Uses [Dockerfile](./Dockerfile) (`node:24-slim`) and Health Check Path `/api/health`.
- Required Render env vars:
  - `NODE_ENV=production`
  - `PORT=3000`
  - `GEMINI_API_KEY` *(secret — set only on Render, never on Vercel)*
  - `GEMINI_MODEL=gemini-3.5-flash-lite`
  - `CLIENT_ORIGIN` *(comma-separated allowed origins, e.g. Vercel + Render URLs)*
  - `DB_PATH` (`/var/data/twiggy_genie.db` on paid Starter disk, or `./data/twiggy_genie.db` on Free ephemeral tier)

### Frontend (Optional Vercel Deployment)
- [client/vercel.json](./client/vercel.json) rewrites `/api/:path*` and `/mcp` directly to `https://twiggy-genie-accio.onrender.com` so `HttpOnly` cookies stay same-origin.
- Vercel project settings: **Root Directory** = `client`, **Framework** = `Vite`, **Build** = `npm run build`, **Output** = `dist`, **Environment Variables** = *none*.

---

## Current Limitations & Next Steps

- **Render Free tier persistence:** Ephemeral filesystem resets SQLite users/orders on restart or deploy, and cold wake-ups can take ~50s. Use Render Starter + Persistent Disk (`render.yaml`) or migrate to Postgres for durable multi-user hosting.
- **Full 40-intent live eval (`npm run eval:live`):** Pending execution; mock eval validates backend guardrails and plumbing, not live Gemini accuracy across all 40 intents.
- **Rate limiting & RBAC:** Rate limiting on `/api/auth/*` and `/api/eval/token`, and separate restaurant/delivery-partner roles for `/api/orders/:id/advance`, are future production enhancements.
- **Opening hours:** `open_hours` strings (including overnight `18:00-02:00`) are returned in API payloads; order gating currently checks the dataset's `is_open` flag.
- **Gemini billing cost:** API `usageMetadata` reports token counts (`input`, `output`, `total`), not billed USD amounts, so `actual_cost_usd` is reported honestly as `null`.
