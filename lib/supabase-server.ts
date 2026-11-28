import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type RouteRow = {
  id: string;
  slug: string;
  target_url: string;
  expected_schema: Record<string, unknown>;
  created_at: string;
};

export type WebhookEventRow = {
  id: string;
  route_slug: string | null;
  status: "delivered" | "healed_delivered" | "failed";
  initial_status_code: number | null;
  final_status_code: number | null;
  raw_payload: Record<string, unknown> | null;
  repaired_payload: Record<string, unknown> | null;
  ai_diagnosis: string | null;
  latency_ms: number | null;
  created_at: string;
};

/**
 * Server-only Supabase client, using the service-role key.
 * NEVER import this from a client component. The service-role key bypasses
 * Row Level Security and must never reach the browser.
 */
export function getSupabaseAdmin(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. " +
        "Copy .env.example to .env.local and fill in both values."
    );
  }
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Public (anon) client, safe for the browser. It can only read what the
 * RLS policies in supabase/schema.sql allow: routes and webhook_events.
 */
export function getSupabaseAnon(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY."
    );
  }
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
