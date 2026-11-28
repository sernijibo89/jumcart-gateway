import { getSupabaseAdmin, type RouteRow } from "./supabase-server";
import {
  deterministicRepair,
  tryFixMalformedJson,
  validateAgainstSchema,
  type ExpectedSchema,
  type JsonObject,
} from "./repair";
import { repairWithGroq } from "./ai-repair";

export type GatewayStatus = "delivered" | "healed_delivered" | "failed";

export type GatewayResult = {
  status: GatewayStatus;
  initial_status_code: number | null;
  final_status_code: number | null;
  ai_diagnosis: string | null;
  repaired_payload: JsonObject | null;
  raw_payload: JsonObject | null;
  latency_ms: number;
  upstream_error?: string;
};

const FORWARD_TIMEOUT_MS = 4000;

async function forward(
  targetUrl: string,
  payload: JsonObject | string,
  healed: boolean
): Promise<{ status: number; bodyText: string }> {
  const res = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(healed ? { "X-Jumcart-Healed": "true" } : {}),
    },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
    signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
  });
  const bodyText = await res.text().catch(() => "");
  return { status: res.status, bodyText: bodyText.slice(0, 500) };
}

async function logEvent(args: {
  routeSlug: string;
  status: GatewayStatus;
  initialStatusCode: number | null;
  finalStatusCode: number | null;
  rawPayload: JsonObject | null;
  repairedPayload: JsonObject | null;
  aiDiagnosis: string | null;
  latencyMs: number;
}): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    await supabase.from("webhook_events").insert({
      route_slug: args.routeSlug,
      status: args.status,
      initial_status_code: args.initialStatusCode,
      final_status_code: args.finalStatusCode,
      raw_payload: args.rawPayload,
      repaired_payload: args.repairedPayload,
      ai_diagnosis: args.aiDiagnosis,
      latency_ms: args.latencyMs,
    });
  } catch {
    // Logging must never break the gateway response.
  }
}

/**
 * Core gateway logic, shared by POST /api/gateway/[slug] and POST /api/simulate.
 * Takes the raw request body as text, so malformed JSON is captured instead
 * of crashing the handler.
 */
export async function handleGateway(
  slug: string,
  rawBody: string
): Promise<GatewayResult & { routeFound: boolean }> {
  const startedAt = Date.now();
  const latency = () => Date.now() - startedAt;

  let parsed: JsonObject | null = null;
  let malformed = false;
  try {
    const value: unknown = JSON.parse(rawBody);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      parsed = value as JsonObject;
    } else {
      malformed = true;
    }
  } catch {
    malformed = true;
  }

  // 1. Look up the route.
  const supabase = getSupabaseAdmin();
  const { data: route, error } = await supabase
    .from("routes")
    .select("id, slug, target_url, expected_schema, created_at")
    .eq("slug", slug)
    .single();

  if (error || !route) {
    return {
      routeFound: false,
      status: "failed",
      initial_status_code: null,
      final_status_code: 404,
      ai_diagnosis: `No route found for slug "${slug}".`,
      repaired_payload: null,
      raw_payload: parsed,
      latency_ms: latency(),
    };
  }

  const routeRow = route as RouteRow;
  const schema = routeRow.expected_schema as ExpectedSchema;

  // 2. Forward the original payload as-is.
  let initial: { status: number; bodyText: string };
  try {
    initial = await forward(routeRow.target_url, parsed ?? rawBody, false);
  } catch (err) {
    const diagnosis =
      err instanceof Error && err.name === "TimeoutError"
        ? `Upstream ${routeRow.target_url} timed out after ${FORWARD_TIMEOUT_MS}ms.`
        : `Upstream request failed: ${err instanceof Error ? err.message : "unknown error"}.`;
    await logEvent({
      routeSlug: slug,
      status: "failed",
      initialStatusCode: null,
      finalStatusCode: null,
      rawPayload: parsed,
      repairedPayload: null,
      aiDiagnosis: diagnosis,
      latencyMs: latency(),
    });
    return {
      routeFound: true,
      status: "failed",
      initial_status_code: null,
      final_status_code: null,
      ai_diagnosis: diagnosis,
      repaired_payload: null,
      raw_payload: parsed,
      latency_ms: latency(),
      upstream_error: diagnosis,
    };
  }

  if (initial.status >= 200 && initial.status < 300) {
    await logEvent({
      routeSlug: slug,
      status: "delivered",
      initialStatusCode: initial.status,
      finalStatusCode: initial.status,
      rawPayload: parsed,
      repairedPayload: null,
      aiDiagnosis: null,
      latencyMs: latency(),
    });
    return {
      routeFound: true,
      status: "delivered",
      initial_status_code: initial.status,
      final_status_code: initial.status,
      ai_diagnosis: null,
      repaired_payload: null,
      raw_payload: parsed,
      latency_ms: latency(),
    };
  }

  // 3. It failed (4xx/5xx). Try to heal.
  const upstreamError = initial.bodyText || `Upstream returned ${initial.status}.`;
  let working: JsonObject | null = parsed;
  let diagnosisParts: string[] = [];

  if (malformed) {
    diagnosisParts.push("Incoming body was malformed JSON.");
    const salvaged = tryFixMalformedJson(rawBody);
    if (salvaged) {
      working = salvaged;
      diagnosisParts.push("Salvaged a JSON object from the malformed body.");
    }
  }

  // 3a. Deterministic repair first — no AI, no cost, no hallucination risk.
  if (working) {
    const repair = deterministicRepair(working, schema);
    diagnosisParts.push(...repair.notes);
    if (repair.valid) {
      try {
        const replay = await forward(routeRow.target_url, repair.repaired, true);
        if (replay.status >= 200 && replay.status < 300) {
          const diagnosis =
            `Upstream returned ${initial.status}. Deterministic repair fixed it: ` +
            repair.notes.join(" ");
          await logEvent({
            routeSlug: slug,
            status: "healed_delivered",
            initialStatusCode: initial.status,
            finalStatusCode: replay.status,
            rawPayload: parsed,
            repairedPayload: repair.repaired,
            aiDiagnosis: diagnosis,
            latencyMs: latency(),
          });
          return {
            routeFound: true,
            status: "healed_delivered",
            initial_status_code: initial.status,
            final_status_code: replay.status,
            ai_diagnosis: diagnosis,
            repaired_payload: repair.repaired,
            raw_payload: parsed,
            latency_ms: latency(),
          };
        }
        diagnosisParts.push(`Deterministic repair replay still failed with ${replay.status}.`);
      } catch {
        diagnosisParts.push("Deterministic repair replay timed out or failed.");
      }
    }
  }

  // 3b. AI repair via Groq, only if deterministic repair was not enough.
  if (process.env.GROQ_API_KEY) {
    try {
      const ai = await repairWithGroq({
        expectedSchema: schema,
        failedStatus: initial.status,
        upstreamError,
        incomingPayload: working ?? rawBody,
      });
      const check = validateAgainstSchema(ai.repaired, schema);
      if (!check.valid) {
        const diagnosis =
          `${ai.diagnosis} The AI repair still does not match the schema ` +
          `(missing: ${check.missing.join(", ") || "none"}; wrong type: ${check.wrongType.join(", ") || "none"}), so it was not replayed.`;
        await logEvent({
          routeSlug: slug,
          status: "failed",
          initialStatusCode: initial.status,
          finalStatusCode: null,
          rawPayload: parsed,
          repairedPayload: ai.repaired,
          aiDiagnosis: diagnosis,
          latencyMs: latency(),
        });
        return {
          routeFound: true,
          status: "failed",
          initial_status_code: initial.status,
          final_status_code: null,
          ai_diagnosis: diagnosis,
          repaired_payload: ai.repaired,
          raw_payload: parsed,
          latency_ms: latency(),
        };
      }
      const replay = await forward(routeRow.target_url, ai.repaired, true);
      if (replay.status >= 200 && replay.status < 300) {
        const diagnosis = `Upstream returned ${initial.status}. AI repair: ${ai.diagnosis}`;
        await logEvent({
          routeSlug: slug,
          status: "healed_delivered",
          initialStatusCode: initial.status,
          finalStatusCode: replay.status,
          rawPayload: parsed,
          repairedPayload: ai.repaired,
          aiDiagnosis: diagnosis,
          latencyMs: latency(),
        });
        return {
          routeFound: true,
          status: "healed_delivered",
          initial_status_code: initial.status,
          final_status_code: replay.status,
          ai_diagnosis: diagnosis,
          repaired_payload: ai.repaired,
          raw_payload: parsed,
          latency_ms: latency(),
        };
      }
      const diagnosis =
        `${ai.diagnosis} Replay of the AI-repaired payload still failed with ${replay.status}.`;
      await logEvent({
        routeSlug: slug,
        status: "failed",
        initialStatusCode: initial.status,
        finalStatusCode: replay.status,
        rawPayload: parsed,
        repairedPayload: ai.repaired,
        aiDiagnosis: diagnosis,
        latencyMs: latency(),
      });
      return {
        routeFound: true,
        status: "failed",
        initial_status_code: initial.status,
        final_status_code: replay.status,
        ai_diagnosis: diagnosis,
        repaired_payload: ai.repaired,
        raw_payload: parsed,
        latency_ms: latency(),
      };
    } catch (err) {
      diagnosisParts.push(
        `AI repair failed: ${err instanceof Error ? err.message : "unknown error"}.`
      );
    }
  } else {
    diagnosisParts.push("No GROQ_API_KEY set, so AI repair was skipped.");
  }

  // 4. Nothing healed it.
  const diagnosis =
    `Upstream returned ${initial.status} (${upstreamError}). ` +
    (diagnosisParts.length > 0 ? diagnosisParts.join(" ") : "No repair could fix the payload.");
  await logEvent({
    routeSlug: slug,
    status: "failed",
    initialStatusCode: initial.status,
    finalStatusCode: null,
    rawPayload: parsed,
    repairedPayload: null,
    aiDiagnosis: diagnosis,
    latencyMs: latency(),
  });
  return {
    routeFound: true,
    status: "failed",
    initial_status_code: initial.status,
    final_status_code: null,
    ai_diagnosis: diagnosis,
    repaired_payload: null,
    raw_payload: parsed,
    latency_ms: latency(),
  };
}
