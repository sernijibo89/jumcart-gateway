import { NextResponse } from "next/server";
import { handleGateway } from "@/lib/gateway";
import type { JsonObject } from "@/lib/repair";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * POST /api/simulate — the playground endpoint.
 * Body: { slug, broken_payload }
 *
 * It fires the payload through the real gateway logic (lib/gateway.ts) —
 * nothing here is faked. The result is the real outcome: the initial
 * status from the destination, the heal attempt, and the final status.
 */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be valid JSON." }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const slug = typeof input.slug === "string" ? input.slug.trim() : "";
  const brokenPayload = input.broken_payload as JsonObject | undefined;

  if (!slug) {
    return NextResponse.json({ error: "slug is required." }, { status: 400 });
  }
  if (!brokenPayload || typeof brokenPayload !== "object" || Array.isArray(brokenPayload)) {
    return NextResponse.json(
      { error: "broken_payload is required and must be a JSON object." },
      { status: 400 }
    );
  }

  let result;
  try {
    result = await handleGateway(slug, JSON.stringify(brokenPayload));
  } catch (err) {
    return NextResponse.json(
      {
        status: "failed",
        error: err instanceof Error ? err.message : "Simulation error.",
      },
      { status: 500 }
    );
  }

  if (!result.routeFound) {
    return NextResponse.json(
      { status: "failed", error: `No route found for slug "${slug}".` },
      { status: 404 }
    );
  }

  return NextResponse.json({
    status: result.status,
    initial_status_code: result.initial_status_code,
    final_status_code: result.final_status_code,
    ai_diagnosis: result.ai_diagnosis,
    repaired_payload: result.repaired_payload,
    raw_payload: result.raw_payload,
    latency_ms: result.latency_ms,
  });
}
