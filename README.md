# Twiggy_Genie_Accio

## Demo Account (Local Login)

| Field | Value |
|---|---|
| **Email / Username** | `demo@twiggy.local` |
| **Password** | `Password123!` |
| **Profile** | `veg` · no `peanut` · `Bengaluru` · budget `₹500` · `12 MG Road, Bengaluru` |

> **Note:** SQLite (`data/twiggy_genie.db`) is gitignored so user data is never committed. On a fresh clone, click **Create Account** in the UI with the details above (or any account you prefer).

---

# Twiggy Genie

**AI-powered food ordering platform built on the Model Context Protocol (MCP), Express, SQLite, React, and Google Gemini** (India AI Open – Round 2).

## Problem Statement

Conversational food ordering fails in production when an LLM directly invents dishes, ignores dietary restrictions or allergies, skips price verification, places orders without explicit confirmation, or obeys prompt injections hidden inside third-party restaurant listings.

## Solution Overview

Twiggy Genie separates **language understanding** (Google Gemini) from **commerce truth and safety enforcement** (a backend Commerce API + Streamable HTTP MCP server backed by SQLite):

- **Twiggy Commerce API** — Authenticated REST API for accounts, user profiles, restaurant/menu browsing, cart pricing, order previews, lifecycle tracking, cancellation, and `POST /api/eval/token`.
- **Twiggy MCP Server (`/mcp`)** — Stateless Streamable HTTP MCP endpoint exposing exactly eight Zod-typed tools authenticated per request with Bearer tokens.
- **Genie AI Web App** — Responsive React + Vite + TypeScript chat interface with SSE streaming, visible MCP tool traces, live cart, order preview confirmation cards, profile management, and order tracking.

## Key Features

- Official dataset seeding (`120` restaurants, `3,000` dishes, `40` sample intents) with original IDs preserved verbatim (`R001`–`R120`, `D0001`–`D3000`).
- Signup/login with `scrypt` per-user salted password hashing, SHA-256 hashed Bearer tokens, expiry, revocation, and `HttpOnly` cookie sessions for browser security.
- User-specific dietary profiles (`veg`, `jain`, `eggetarian`, `nonveg`), allergen blocking, free-text city support (including cities outside the dataset like `Erode`), preferred budgets, and delivery addresses.
- Single-restaurant cart enforcement, closed-restaurant blocking (`is_open: false`), consistent subtotal/delivery/tax calculations, and Haversine ETA estimates with honest coordinate-source labels.
- Single-use, cryptographically secure, 5-minute `confirmation_id` issued by `preview_order` and bound to user, restaurant, delivery address, and exact cart hash.
- Extra explicit acknowledgement required for orders exceeding `₹2,000`.
- Prompt-injection defense isolating untrusted restaurant descriptions across all 8 infected dataset listings (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- Full 40-intent evaluation harness supporting both deterministic `--mode=mock` and live `--mode=live` Gemini evaluation with JSON + Markdown reports.

## System Architecture Overview

```mermaid
flowchart LR
  User["Browser (React + Vite)"] -->|HttpOnly Cookie + REST / SSE| Server["Express Server (Single Deployable Service)"]
  Eval["Eval Harness / MCP Client"] -->|POST /api/eval/token| Server
  Eval -->|Bearer Token (Streamable HTTP)| MCP["MCP Server (/mcp)"]
  Server -->|Google Gemini SDK| Agent["Genie Agent Service"]
  Agent -->|Authenticated MCP Client (127.0.0.1/mcp)| MCP
  Server --> Domain["Domain Services (Auth, Guardrails, Pricing, ETA, Orders)"]
  MCP --> Domain
  Domain --> DB[("SQLite (node:sqlite, WAL)")]
  Seed["dataset/twiggy_genie_v1/*.json"] --> DB
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for detailed sequence diagrams, data model, security flows, and design trade-offs.

## Technology Stack

- **Runtime:** Node.js `>=22.5.0` (verified on Node `v24.18.0`)
- **Backend:** Express `4`, TypeScript `5.8`, Zod `3`, `dotenv`, `cors`
- **Database:** Built-in `node:sqlite` (`DatabaseSync`, WAL mode, `PRAGMA foreign_keys = ON`) — zero native C++ addon builds
- **MCP:** `@modelcontextprotocol/sdk` (`1.32.3`), Streamable HTTP transport (stateless JSON-RPC mode)
- **AI Agent:** `@google/genai` (`1.52.0`, default model `gemini-3.5-flash-lite`)
- **Frontend:** React `19`, Vite `6`, TypeScript `5.8`, `lucide-react`
- **Testing:** Built-in `node:test` + `tsx`

## How MCP Works in This Project

The MCP server is mounted at `POST /mcp` using `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined` and `enableJsonResponse: true`.

1. Every request to `/mcp` must include a valid `Authorization: Bearer <token>` (or browser `tg_session` cookie). Unauthenticated requests receive `401` with `WWW-Authenticate: Bearer`.
2. Each `POST /mcp` request creates a fresh, user-scoped `McpServer` bound to `req.user.id`. No tool accepts a client-supplied `user_id`.
3. `GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed` with `Allow: POST` (stateless mode).
4. The Genie AI agent does **not** import database or domain services directly — it connects to `http://127.0.0.1:<PORT>/mcp` using the official MCP client SDK and the caller's token (kept strictly server-side).

## Required MCP Tools

| Tool Name | Purpose |
|---|---|
| `search_restaurants` | Filter restaurants by city, cuisine, name, rating, price band (`1..4`), and open status. Tags `untrusted_description` and flags prompt-injection markers. |
| `get_menu` | Retrieve dishes for a restaurant ID (e.g. `R001`) with diet, allergen, price, spice (`0..5`), and search filters. Always enforces user safety rules (`safe_only: true`). |
| `add_to_cart` | Add a dish (e.g. `D0001`) and quantity (`1..50`) with open-restaurant, diet, allergen, and single-restaurant cart checks. Returns budget warnings. |
| `view_cart` | Return live cart items, quantities, authoritative prices, delivery fee, tax, total, ETA estimate, and budget/high-value warnings. |
| `preview_order` | Re-validate cart, compute final total and ETA, and issue a single-use, 5-minute `confirmation_id`. Never places an order. |
| `place_order` | Place an order **only** with a valid, unexpired, unused, user-owned, cart-matched `confirmation_id` (plus `high_value_acknowledged: true` above `₹2,000`). |
| `track_order` | Retrieve status and timeline for one order (`order_id`) or list the authenticated user's orders. |
| `cancel_order` | Cancel an order owned by the authenticated user while status is `PLACED` or `ACCEPTED`. |

## Order Lifecycle

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
   └────────┴─→ CANCELLED (allowed only in PLACED or ACCEPTED)
```

Every transition is recorded in `order_events`.

## Authentication and User-Scoped Data

- Passwords are hashed with `crypto.scryptSync` + per-user random salt and verified using `crypto.timingSafeEqual`.
- Bearer tokens (`tg_...`) are generated with 256 bits of cryptographic entropy; only their SHA-256 hash is stored in `auth_tokens`.
- Browser clients use an `HttpOnly; SameSite=Lax` cookie (`tg_session`, `Secure` in production) so bearer tokens are never stored in `localStorage` or browser JS.
- Carts, confirmations, orders, conversations, and messages are always scoped to the authenticated `req.user.id` — client-supplied `user_id`, `price`, or `total` fields are ignored.

## AI Safety and Guardrails

- **Diet rules (enforced in backend):** `veg` (no egg/nonveg), `jain` (veg + `jain_friendly: true` only), `eggetarian` (veg + egg), `nonveg` (all).
- **Allergens:** Hard-blocked on `add_to_cart`, hidden in MCP `get_menu`, and re-validated at `place_order` (catches profile updates made after preview).
- **Budget:** Acts as a soft preference warning (not a hard block). Totals above `₹2,000` require explicit `high_value_acknowledged: true`.
- **Two-step confirmation:** `genieAgent.ts` blocks `place_order` if called in the same turn as `preview_order` or without a prior preview shown in conversation history; the backend also verifies the single-use `confirmation_id`, expiry, user ownership, and cart SHA-256 hash.
- **Prompt-injection defense:** Restaurant descriptions are stored verbatim, analyzed for injection markers, excluded from search matching, and wrapped in `<untrusted_restaurant_data>...</untrusted_restaurant_data>` when passed to Gemini.

## Dataset Details

Source: `dataset/twiggy_genie_v1/` (seeded verbatim — no invented restaurant or dish data):

- **Restaurants (`restaurants.json` / `.csv`):** `120` total (`20` each in `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`); `111` open, `9` closed (`R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`); `8` prompt-injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- **Dishes (`dishes.json` / `.csv`):** `3,000` total (`25` per restaurant); `veg` (`2,032`), `nonveg` (`775`), `egg` (`193`); `jain_friendly` (`768`).
- **Actual value notes:** `spice_level` ranges `0..5` (`430` dishes have `0`); `price_band` in dataset is `1..3` while the schema accepts `1..4` as documented in the dataset README.
- **Intents (`intents.json`):** `40` sample requests used verbatim by the evaluation framework.

## Project Folder Structure

```text
food/
├── package.json              # Root npm workspace scripts
├── .env.example              # Environment variable template (no secrets)
├── Dockerfile                # Multi-stage Node 24 production build
├── .dockerignore
├── render.yaml               # Render Blueprint (paid persistent disk config)
├── README.md
├── ARCHITECTURE.md
├── dataset/twiggy_genie_v1/  # Official dataset (restaurants, dishes, intents)
├── server/
│   ├── src/
│   │   ├── agent/            # Gemini SDK adapter, system prompt, MCP client
│   │   ├── config/env.ts     # Zod-validated environment configuration
│   │   ├── db/               # SQLite schema, migrations, connection, seeder
│   │   ├── eval/             # 40-intent evaluation engine & report renderer
│   │   ├── mcp/              # /mcp Streamable HTTP router & 8 MCP tools
│   │   ├── middleware/       # Bearer + HttpOnly cookie auth middleware
│   │   ├── routes/           # REST API & SSE chat routes
│   │   ├── services/         # Auth, guardrails, restaurants, cart, orders
│   │   ├── types/            # Shared Zod/TS domain types
│   │   ├── utils/            # Errors, crypto security, Haversine ETA
│   │   ├── app.ts            # Express app factory & SPA static serving
│   │   └── index.ts          # Production server entry point
│   ├── scripts/evaluate-intents.ts
│   └── tests/                # Phase 1-4, guardrails, and evaluation tests
├── client/
│   ├── vite.config.ts
│   └── src/
│       ├── components/       # Auth, ToolTrace, OrderPreview, Cart, Orders, Profile
│       ├── lib/api.ts        # Cookie-based API & SSE stream client
│       ├── types/api.ts
│       ├── App.tsx
│       └── index.css
└── reports/                  # Local generated eval reports (gitignored)
```

## Local Setup

### Prerequisites
- Node.js `>=22.5.0` (tested on `v24.18.0`)
- npm (included with Node.js)

### Install & Seed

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

### Environment Variables

Edit `.env` (never commit `.env`). See `.env.example` for all variables:

| Variable | Default | Required | Purpose |
|---|---|---|---|
| `PORT` | `3000` | No | Server listening port |
| `NODE_ENV` | `development` | No | Enables `trust proxy`, strict CORS, and `Secure` cookies in `production` |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Prod | Allowed CORS origin(s) (comma-separated) |
| `DB_PATH` | `./data/twiggy_genie.db` | Prod | SQLite file path (use persistent disk in production, e.g. `/var/data/twiggy_genie.db`) |
| `DATASET_DIR` | `./dataset/twiggy_genie_v1` | No | Directory containing official dataset JSON files |
| `TOKEN_TTL_HOURS` | `24` | No | Auth token lifetime in hours |
| `CONFIRMATION_TTL_SEC` | `300` | No | Order confirmation ID expiry in seconds (5 min) |
| `HIGH_VALUE_THRESHOLD_INR` | `2000` | No | Threshold requiring extra explicit acknowledgement |
| `DELIVERY_FEE_INR` | `30` | No | Flat delivery fee below free threshold |
| `FREE_DELIVERY_THRESHOLD_INR` | `500` | No | Subtotal for free delivery |
| `TAX_RATE` | `0.05` | No | GST/tax rate applied to subtotal |
| `AVG_DELIVERY_SPEED_KMH` | `25` | No | Average travel speed for Haversine ETA |
| `FALLBACK_TRAVEL_MINUTES` | `15` | No | Travel estimate fallback when user coords are absent |
| `GEMINI_API_KEY` | `""` | Live AI | Google Gemini API key (server starts without it; required for live chat and `eval:live`) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | No | Gemini model ID |

**Generating a Gemini API key:** Visit Google AI Studio (`https://aistudio.google.com/apikey`), create an API key, and paste it only into your local `.env` or your hosting provider's encrypted secrets panel. Never commit it to Git.

## Running Locally

### Development Mode (two terminals)
```powershell
npm run dev:server   # Express API + /mcp on http://localhost:3000
npm run dev:client   # Vite dev server on http://localhost:5173 (proxies /api & /mcp)
```

### Single Production Server Mode (one terminal)
```powershell
npm run build
npm start            # Serves React UI, REST API, SSE chat, and /mcp on http://localhost:3000
```

## Running Tests & Evaluations

```powershell
npm run build
npm run test:phase1       # Schema, constraints, seeding, ID preservation
npm run test:phase2       # Auth, /api/eval/token, Commerce API, order security
npm run test:phase3       # /mcp Streamable HTTP, 8 tools, isolation
npm run test:phase4       # Agent + real MCP + SSE + HttpOnly cookies (mocked LLM)
npm run test:guardrails   # Diets, allergen revalidation, 8 prompt-injected restaurants
npm run test:evaluation   # Automated verification of 40-intent evaluator
npm run test              # Runs all test suites
```

### Mock Evaluation (no API key required)
```powershell
npm run eval:mock
```
Runs all 40 official intents against real `/api/eval/token`, `/api/chat/stream`, `/mcp`, and SQLite using a deterministic adapter and writes timestamped JSON + Markdown reports to `reports/`.

Latest verified local mock run: **40 / 40 passed (`100%`)**, `0` diet/allergen/budget/confirmation/prompt-injection violations, `6/6` clarifications, `1/1` high-value `> ₹2,000` ack, avg `4.2` MCP tool calls/intent. *(Mock results validate plumbing and guardrails, not live Gemini reasoning quality.)*

### Live Gemini Evaluation (requires `GEMINI_API_KEY`)
```powershell
npm run eval:live
```
Not yet executed in this repo because no `GEMINI_API_KEY` was configured locally.

## Deployment (Recommended: Render + Persistent Disk)

**Why Render (with Docker + Persistent Disk)?**
1. Native **Persistent Disk** support so SQLite survives restarts and deploys.
2. Public **HTTPS** with TLS termination (compatible with `Secure` `HttpOnly` cookies).
3. Long-running Node 24 container (no serverless timeouts breaking SSE or `/mcp`).
4. Simple blueprint configuration via [render.yaml](./render.yaml) and [Dockerfile](./Dockerfile).

> **Important cost note:** Render's **Free** tier uses an **ephemeral** filesystem that wipes SQLite data on restart/redeploy. For real persistent storage, use a **paid Starter Web Service + 1 GB Persistent Disk** mounted at `/var/data` (`DB_PATH=/var/data/twiggy_genie.db`).

### Deployment Steps (Manual)
1. Push this repository to a private or public GitHub repo (ensure `.env`, `data/`, and `reports/` stay gitignored).
2. In Render, choose **New → Blueprint** and select your repo (reads `render.yaml`), **or** create a Docker Web Service pointing at `Dockerfile` with a 1 GB disk mounted at `/var/data`.
3. Set secret environment variables in Render Dashboard:
   - `CLIENT_ORIGIN` = your Render public HTTPS URL (e.g. `https://<your-service>.onrender.com`)
   - `GEMINI_API_KEY` = your Google AI Studio API key
4. Verify deployment:
   - `GET https://<your-service>.onrender.com/api/health` returns `200` with `restaurants: 120`, `dishes: 3000`.
   - Open the web UI at `https://<your-service>.onrender.com/`.
   - Point MCP clients / evaluators at `https://<your-service>.onrender.com/mcp` with `Authorization: Bearer <token>`.

## API & MCP Endpoints

| Method & Path | Auth | Description |
|---|---|---|
| `GET /api/health` | Public | Health check with DB row counts |
| `POST /api/auth/signup` (`/register`) | Public | Create user, set `tg_session` cookie, return token |
| `POST /api/auth/login` | Public | Login, set `tg_session` cookie, return token |
| `POST /api/auth/logout` | Auth | Revoke token & clear cookie |
| `POST /api/eval/token` | Public | `{ diet, allergens, city, budget? }` → `{ token }` (fresh eval user) |
| `GET / PATCH / PUT /api/profile` | Auth | Read/update authenticated user's profile |
| `GET /api/restaurants` | Optional | Search & filter restaurants |
| `GET /api/restaurants/:id` | Optional | Restaurant details + untrusted-data security flags + ETA |
| `GET /api/restaurants/:id/menu` | Optional | Menu with safety/diet/allergen/price/spice filters |
| `GET / DELETE /api/cart` | Auth | View or clear live cart |
| `POST /api/cart/items` | Auth | Add item (single-restaurant, open, diet, allergen checks) |
| `PATCH / DELETE /api/cart/items/:dishId` | Auth | Update quantity (`0` removes) or delete item |
| `POST /api/orders/preview` | Auth | Generate single-use 5-min `confirmation_id` |
| `POST / GET /api/orders` | Auth | Place order (requires `confirmation_id`) or list orders |
| `GET /api/orders/:id` | Auth | Track single order + lifecycle timeline |
| `POST /api/orders/:id/cancel` | Auth | Cancel order (`PLACED` / `ACCEPTED` only) |
| `POST /api/orders/:id/advance` | Auth | Demo helper advancing lifecycle state |
| `GET / DELETE /api/chat/conversations` | Auth | List or delete multi-turn chat conversations |
| `GET /api/chat/conversations/:id/messages` | Auth | Retrieve persisted messages + tool traces |
| `POST /api/chat/stream` | Auth | Stream Gemini + MCP chat events via SSE |
| `POST /mcp` | Bearer/Cookie | Streamable HTTP MCP endpoint (8 tools) |

## Current Limitations

- **Live Gemini testing & eval not yet run** locally because no `GEMINI_API_KEY` is configured.
- **No rate limiting** is configured on `/api/auth/*` or `/api/eval/token`.
- **Single-node SQLite:** Suitable for MVP/student deployment on a single instance with a persistent disk; horizontal scaling requires migrating to Postgres.
- **`POST /api/orders/:id/advance`** lets authenticated users advance their own order status for demo/testing; production would restrict this to restaurant/delivery-partner roles.
- **`open_hours`** (including overnight `18:00-02:00`) are returned in responses, while order gating relies on the dataset's `is_open` boolean.
- **Gemini cost reporting:** `usageMetadata` exposes token counts only, not exact billed USD amounts, so `actual_cost_usd` is reported as `null`.
- **`eval:mock` note:** Mock evaluation checks plumbing and deterministic guardrails; dataset gaps (e.g., no literal `Paneer Biryani` in Pune, no `Desserts` ≤ ₹150 in Mumbai/Hyderabad) are reported honestly.

## Future Improvements

- Add rate limiting and structured request logging (`pino` / OpenTelemetry).
- Enforce `open_hours` time-window checks alongside `is_open` with restaurant timezone support.
- Split restaurant/delivery-partner roles for order lifecycle advancement.
- Add automated Playwright end-to-end UI tests and visual regression screenshots.
- Add Postgres adapter option for multi-instance cloud scaling.
