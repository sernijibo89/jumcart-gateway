import { NextResponse } from "next/server";
import { handleGateway } from "@/lib/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/gateway/[slug]
 * The self-healing webhook gateway. See lib/gateway.ts for the full flow:
 * forward -> on 4xx/5xx deterministic repair -> Groq AI repair -> replay.
 */
export async function POST(
  req: Request,
  { params }: { params: { slug: string } }
) {
  const rawBody = await req.text();

  let result;
  try {
    result = await handleGateway(params.slug, rawBody);
  } catch (err) {
    // The gateway never crashes on an unexpected error.
    return NextResponse.json(
      {
        status: "failed",
        error: err instanceof Error ? err.message : "Gateway error.",
      },
      { status: 500 }
    );
  }

  if (!result.routeFound) {
    return NextResponse.json(
      { status: "failed", error: `No route found for slug "${params.slug}".` },
      { status: 404 }
    );
  }

  const httpStatus =
    result.status === "delivered" || result.status === "healed_delivered"
      ? 200
      : 502;

  return NextResponse.json(
    {
      status: result.status,
      initial_status_code: result.initial_status_code,
      final_status_code: result.final_status_code,
      ai_diagnosis: result.ai_diagnosis,
      repaired_payload: result.repaired_payload,
      latency_ms: result.latency_ms,
    },
    { status: httpStatus }
  );
}
