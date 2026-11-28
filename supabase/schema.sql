-- JumcartFlow — Supabase schema (new gateway tables + seeds)
-- Run this in the Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
--
-- IMPORTANT — this repo's Supabase project ALREADY has a webhook_events
-- table from the earlier gateway (columns: ts, ep_name, resp, status,
-- latency, note) and an events / endpoints setup used by the existing
-- dashboard (/api/events), /api/heal, /api/replay and /api/p/[proxy_id].
-- CREATE TABLE IF NOT EXISTS below will NOT add the new columns to that
-- existing table, so the ALTER TABLE statements after the CREATE TABLEs
-- add every new column if it is missing. They are no-ops on a fresh DB.
-- Do NOT drop the old table: the existing dashboard still reads it.
-- The new gateway writes to the NEW columns only (route_slug,
-- initial_status_code, final_status_code, raw_payload, repaired_payload,
-- ai_diagnosis, latency_ms, created_at). The old status values (e.g. 'ok')
-- are left alone — no CHECK constraint is added to the old table.

-- JumcartFlow — Supabase schema
-- Run this in the Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- It is safe to run twice: tables are created only if missing, seeds use
-- ON CONFLICT DO UPDATE.

-- Routes: one row per destination webhook. The gateway looks up a route
-- by slug, then forwards the payload to target_url and checks it against
-- expected_schema.
create table if not exists public.routes (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  target_url text not null,
  expected_schema jsonb not null,
  created_at timestamptz not null default now()
);

-- Webhook events: the audit trail. Every gateway attempt writes one row.
create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  route_slug text references public.routes (slug) on delete set null,
  status text not null check (status in ('delivered', 'healed_delivered', 'failed')),
  initial_status_code int,
  final_status_code int,
  raw_payload jsonb,
  repaired_payload jsonb,
  ai_diagnosis text,
  latency_ms int,
  created_at timestamptz not null default now()
);

-- Make this safe on the existing database: add any missing new columns.
alter table public.webhook_events add column if not exists route_slug text references public.routes (slug) on delete set null;
alter table public.webhook_events add column if not exists initial_status_code int;
alter table public.webhook_events add column if not exists final_status_code int;
alter table public.webhook_events add column if not exists raw_payload jsonb;
alter table public.webhook_events add column if not exists repaired_payload jsonb;
alter table public.webhook_events add column if not exists ai_diagnosis text;
alter table public.webhook_events add column if not exists latency_ms int;
alter table public.webhook_events add column if not exists created_at timestamptz not null default now();

create index if not exists webhook_events_route_slug_idx
  on public.webhook_events (route_slug);
create index if not exists webhook_events_created_at_idx
  on public.webhook_events (created_at desc);

-- Seed routes.
-- IMPORTANT: target_url must point at a live demo destination.
-- Replace https://jumcart.com with your own Vercel URL after deploy
-- (for example https://jumcartflow-xyz.vercel.app), or point it at any
-- endpoint of your own that validates the payload. The demo target below
-- is the built-in /api/demo-target route in this repo: it returns 400 when
-- the payload has wrong keys/types and 200 when it matches the schema.
insert into public.routes (slug, target_url, expected_schema) values
(
  'opay-webhook-test',
  'https://jumcart.com/api/demo-target',
  '{
    "type": "object",
    "required": ["amount", "currency", "reference", "customer_email"],
    "properties": {
      "amount": { "type": "number" },
      "currency": { "type": "string" },
      "reference": { "type": "string" },
      "customer_email": { "type": "string" }
    }
  }'::jsonb
),
(
  'stripe-test',
  'https://jumcart.com/api/demo-target',
  '{
    "type": "object",
    "required": ["amount", "currency", "payment_id", "customer_email"],
    "properties": {
      "amount": { "type": "number" },
      "currency": { "type": "string" },
      "payment_id": { "type": "string" },
      "customer_email": { "type": "string" }
    }
  }'::jsonb
)
on conflict (slug) do update set
  target_url = excluded.target_url,
  expected_schema = excluded.expected_schema;

-- Row Level Security: the gateway uses the service-role key (server only),
-- which bypasses RLS. The dashboard feed reads through the anon key, so
-- allow public read of webhook_events and routes, and no public writes.
-- If you prefer a locked-down database, skip the policies below and read
-- the feed through a server API route instead (app/api/gateway-events already does
-- this with the service-role key, so the feed works either way).
alter table public.routes enable row level security;
alter table public.webhook_events enable row level security;

drop policy if exists "Public read routes" on public.routes;
create policy "Public read routes" on public.routes
  for select using (true);

drop policy if exists "Public read webhook_events" on public.webhook_events;
create policy "Public read webhook_events" on public.webhook_events
  for select using (true);
