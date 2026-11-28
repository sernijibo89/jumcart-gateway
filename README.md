# jumcart-gateway
Autonomous, self-healing webhook gateway and resilient transaction router with AI diagnostics and voice-native escalation.

> This repo already had a working gateway (proxy at `/api/p/[proxy_id]`, heal at `/api/heal`, replay at `/api/replay`, audit feed at `/api/events`, dashboard at `/` and `/dashboard`). The new code below ADDS a second, schema-driven gateway (`/api/gateway/[slug]`) with deterministic + Groq AI repair, a demo target, a simulator, and a playground at `/gateway`. None of the existing routes, pages, or `lib/supabase.ts` were changed.

---

# JumcartFlow — Self-Healing Webhook Gateway

**JumcartFlow** is an autonomous, self-healing webhook gateway and AI API middleware. It sits between webhook senders (Stripe, OPay, HubSpot, or any custom API) and your destination endpoints. When a webhook fails with a 4xx/5xx, JumcartFlow intercepts the failure in real time, diagnoses the root cause, repairs the payload — without ever inventing business data — replays it, and logs a full audit trail.

## The problem

Modern B2B SaaS, FinTech, and payment integrations break silently or loudly when an upstream provider changes a payload key, sends a stringified number instead of an integer, or drifts a schema. Companies lose transactions, break CRM syncs, and burn hours of engineering time debugging by hand.

## The solution

Instead of just logging failed webhooks and forcing developers to replay them manually, JumcartFlow:

1. **Forwards** the webhook to its destination (fast — 4-second timeout, so providers like OPay that expect a ~5-second acknowledgement never hang).
2. **Intercepts** 4xx/5xx failures.
3. **Repairs deterministically first** — renames keys (`amt` → `amount`), coerces types (`"50000"` → `50000`), fixes malformed JSON. No AI, no cost, no hallucination risk.
4. **Repairs with AI when needed** — Groq `llama-3.3-70b-versatile`, temperature 0, strict JSON Schema output, with a system prompt that forbids inventing values.
5. **Replays** the healed payload with header `X-Jumcart-Healed: true`.
6. **Logs** everything to Supabase: status, status-code transition (`400 → 200`), latency, diagnosis, raw and repaired payloads.

## Architecture

```
Sender (Stripe / OPay / HubSpot)
        │  POST /api/gateway/[slug]
        ▼
┌──────────────────────────────┐
│  JumcartFlow (Next.js,       │
│  Vercel Hobby)               │
│                              │
│  1. Look up route in         │
│     Supabase (routes)        │
│  2. Forward to target_url    │
│     (AbortSignal.timeout(    │
│      4000))                  │
│  3. 2xx → log "delivered"    │
│  4. 4xx/5xx → deterministic  │
│     repair → Groq AI repair  │
│     → replay (X-Jumcart-     │
│     Healed: true)            │
│  5. Log to webhook_events    │
└──────────────────────────────┘
        │
        ▼
Destination endpoint          Supabase PostgreSQL
(routes.target_url)             routes · webhook_events
```

### Database (Supabase PostgreSQL)

- `routes` — `id`, `slug` (unique), `target_url`, `expected_schema` (jsonb), `created_at`
- `webhook_events` — `id`, `route_slug`, `status` (`delivered` | `healed_delivered` | `failed`), `initial_status_code`, `final_status_code`, `raw_payload`, `repaired_payload`, `ai_diagnosis`, `latency_ms`, `created_at`

Full SQL + seed data: `supabase/schema.sql`.

### Routes in this repo

| Route | Purpose |
| --- | --- |
| `POST /api/gateway/[slug]` | The gateway. Forward, heal, replay, log. |
| `POST /api/demo-target` | Demo destination: 400 on wrong keys/types, 200 on a clean payload. The seed routes point here, so the demo works with no external service. |
| `POST /api/routes` · `GET /api/routes` | Create / list routes. |
| `POST /api/simulate` | Playground: fires a payload through the real gateway logic and returns the full result. |
| `GET /api/gateway-events` | Latest 20 new-gateway webhook events for the /gateway playground feed. The existing dashboard keeps using `GET /api/events` (old schema) — it is unchanged. |
| `GET /` | Landing page, live playground, live audit feed, route creation form. |

## Local setup

```bash
git clone <your-repo>
cd jumcartflow
npm install
cp .env.example .env.local
# fill in the four values in .env.local
npm run dev
# open http://localhost:3000
```

### 1. Supabase

1. Create a free project at https://supabase.com.
2. Open **SQL Editor → New query**, paste `supabase/schema.sql`, and run it. It creates both tables, indexes, RLS read policies, and seeds `opay-webhook-test` and `stripe-test`.
3. **Important:** the seed `target_url` is `https://jumcart.com/api/demo-target`. Replace `https://jumcart.com` with your own deployed URL (or a local tunnel URL for local testing) — either edit the seed in `supabase/schema.sql` before running it, or update the rows in the Supabase Table Editor.
4. Copy the project URL and keys from **Settings → API**:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (server only — never expose it to the browser)

### 2. Groq

1. Create a free API key at https://console.groq.com.
2. Set `GROQ_API_KEY` in `.env.local`. The gateway uses model `llama-3.3-70b-versatile`, temperature `0`, strict JSON Schema output.
3. If `GROQ_API_KEY` is not set, the gateway still works: deterministic repair runs, and AI repair is skipped with a note in the diagnosis.

### Environment variables

| Variable | Where |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase Settings → API |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase Settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Settings → API (server only) |
| `GROQ_API_KEY` | Groq console |

## Test the healed flow (curl)

Start the dev server (`npm run dev`), then:

```bash
# 1. Check the seeded route exists
curl http://localhost:3000/api/routes

# 2. Fire a BROKEN payload at the gateway.
#    "amt" instead of "amount", amount as a string.
#    The demo target returns 400, JumcartFlow heals it, replays it, and returns 200.
curl -X POST http://localhost:3000/api/gateway/opay-webhook-test \
  -H 'content-type: application/json' \
  -d '{"amt": "50000", "currency": "NGN", "reference": "OPAY-2026-0001", "customer_email": "buyer@example.com"}'

# Expected response (status 200):
# {"status":"healed_delivered","initial_status_code":400,"final_status_code":200,
#  "ai_diagnosis":"Upstream returned 400. Deterministic repair fixed it: Renamed key \"amt\" to \"amount\". Coerced \"amount\" from \"50000\" to 50000.",
#  "repaired_payload":{"amount":50000,"currency":"NGN","reference":"OPAY-2026-0001","customer_email":"buyer@example.com"},
#  "latency_ms":123}

# 3. Fire a CLEAN payload — it should deliver first time, no heal needed.
curl -X POST http://localhost:3000/api/gateway/opay-webhook-test \
  -H 'content-type: application/json' \
  -d '{"amount": 50000, "currency": "NGN", "reference": "OPAY-2026-0001", "customer_email": "buyer@example.com"}'
# Expected: {"status":"delivered","initial_status_code":200,"final_status_code":200,...}

# 4. See the audit trail
curl http://localhost:3000/api/gateway-events

# 5. Or use the playground endpoint directly
curl -X POST http://localhost:3000/api/simulate \
  -H 'content-type: application/json' \
  -d '{"slug": "opay-webhook-test", "broken_payload": {"amt": "50000", "currency": "NGN", "reference": "OPAY-2026-0001", "customer_email": "buyer@example.com"}}'
```

> **Note on the demo target:** the seed routes point at `https://jumcart.com/api/demo-target`. For local testing, update the `opay-webhook-test` route's `target_url` to `http://localhost:3000/api/demo-target` (via the Supabase Table Editor, or `POST /api/routes` with a new slug). The one-click playground on the home page uses `/api/simulate`, which runs the same real gateway logic — it works as soon as the route's `target_url` is reachable from the server.

## Deploy to Vercel (Hobby, free)

1. Push this repo to GitHub (public repo, clear README — this file).
2. In Vercel, **Add New → Project**, import the repo.
3. Set the four environment variables above in **Settings → Environment Variables** (all environments).
4. Deploy. Vercel Hobby is enough — no paid add-ons.
5. After deploy, update the seed routes' `target_url` to your Vercel URL + `/api/demo-target` (for example `https://jumcartflow-xyz.vercel.app/api/demo-target`), or create fresh routes from the home page form.
6. Verify live:
   ```bash
   curl -X POST https://<your-vercel-url>/api/gateway/opay-webhook-test \
     -H 'content-type: application/json' \
     -d '{"amt": "50000", "currency": "NGN", "reference": "OPAY-2026-0001", "customer_email": "buyer@example.com"}'
   ```
   Expect `healed_delivered`, `400 → 200`.

## Data integrity — the one rule

The repair engine may fix key names, type coercion, and malformed JSON structure to match `expected_schema`. It must **never** hallucinate or invent fake business values. If a required field is missing and cannot be derived from the incoming payload, it stays missing, the heal fails, and the diagnosis says so. This rule is enforced in `lib/repair.ts`, in the Groq system prompt in `lib/ai-repair.ts`, and again by `validateAgainstSchema` before any replay.

## Tech stack

- Next.js 14 (App Router), TypeScript (strict), Tailwind CSS — no `src/` directory, `@/*` import alias
- Supabase PostgreSQL via `@supabase/supabase-js`
- Groq SDK (`groq-sdk`), `llama-3.3-70b-versatile`, temperature 0, strict JSON Schema structured outputs
- Vercel Hobby. Strict $0-budget / free-tier only — no paid services.

## Optional: Google Gemini fallback

Gemini is **not** a dependency of this project and no Gemini SDK is installed. If you later want it as a fallback when Groq fails, add it in `lib/ai-repair.ts` behind an optional `GEMINI_API_KEY` env var using a plain `fetch` call to the Gemini REST API — do not make it required, and do not change the no-invention rule.
