import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/demo-target
 *
 * A demo destination endpoint, so reviewers can watch a 400 -> 200 heal
 * without any external service. It returns 400 when the payload has wrong
 * keys or types, and 200 when it is clean:
 *  - "amt" present instead of "amount"          -> 400
 *  - "amount" as a string ("50000")             -> 400
 *  - "amount" missing, or "currency" missing    -> 400
 *  - amount is a number and currency is a string -> 200
 *
 * The seed routes in supabase/schema.sql point at this endpoint.
 */
export async function POST(req: Request) {
  let payload: Record<string, unknown>;
  try {
    const value: unknown = await req.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return NextResponse.json(
        { ok: false, error: "Body must be a JSON object." },
        { status: 400 }
      );
    }
    payload = value as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Body is not valid JSON." },
      { status: 400 }
    );
  }

  const problems: string[] = [];
  if ("amt" in payload) problems.push('wrong key "amt" — expected "amount"');
  if (!("amount" in payload)) problems.push('missing "amount"');
  else if (typeof payload.amount !== "number") {
    problems.push(`"amount" must be a number, got ${typeof payload.amount}`);
  }
  if (!("currency" in payload)) problems.push('missing "currency"');
  else if (typeof payload.currency !== "string") {
    problems.push(`"currency" must be a string, got ${typeof payload.currency}`);
  }

  if (problems.length > 0) {
    return NextResponse.json(
      { ok: false, error: "Payload rejected.", problems },
      { status: 400 }
    );
  }

  return NextResponse.json({
    ok: true,
    message: "Payload accepted.",
    received: payload,
    healed: req.headers.get("X-Jumcart-Healed") === "true",
  });
}
