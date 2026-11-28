import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/gateway-events — latest 20 webhook events, newest first, for the dashboard feed. */
export async function GET() {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("webhook_events")
      .select(
        "id, route_slug, status, initial_status_code, final_status_code, raw_payload, repaired_payload, ai_diagnosis, latency_ms, created_at"
      )
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) throw error;
    return NextResponse.json({ events: data ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not load events." },
      { status: 500 }
    );
  }
}
