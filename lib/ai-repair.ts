import Groq from "groq-sdk";
import type { ExpectedSchema, JsonObject } from "./repair";

export type AiRepairResult = {
  diagnosis: string;
  repaired: JsonObject;
};

const AI_TIMEOUT_MS = 4000;

const SYSTEM_PROMPT = [
  "You repair webhook payloads so they match a target JSON schema.",
  "Rules you must follow:",
  "1. Only rename keys, fix types (for example stringified numbers to numbers), and fix JSON structure.",
  "2. NEVER invent, guess, or hallucinate business values. If a required field is missing from the incoming payload, leave it out and say so in the diagnosis.",
  "3. Never change a real business value: amounts, references, emails, and IDs must stay exactly as sent, apart from type coercion.",
  "4. Reply with JSON only, matching the schema you are given.",
].join("\n");

/**
 * Ask Groq to diagnose a failed webhook and return a repaired payload.
 * Model: llama-3.3-70b-versatile, temperature 0, strict JSON Schema output.
 * Returns exactly { diagnosis, repaired_json_string } from the model, parsed
 * and validated by the caller. Throws on timeout or on a bad response —
 * the gateway treats that as a failed heal, never as a fake success.
 */
export async function repairWithGroq(args: {
  expectedSchema: ExpectedSchema;
  failedStatus: number;
  upstreamError: string;
  incomingPayload: JsonObject | string;
}): Promise<AiRepairResult> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not set.");
  }

  const groq = new Groq({ apiKey });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const completion = await groq.chat.completions.create(
      {
        model: "llama-3.3-70b-versatile",
        temperature: 0,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              expected_schema: args.expectedSchema,
              failed_status: args.failedStatus,
              upstream_error: args.upstreamError,
              incoming_payload: args.incomingPayload,
            }),
          },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "webhook_repair",
            strict: true,
            schema: {
              type: "object",
              properties: {
                diagnosis: { type: "string" },
                repaired_json_string: { type: "string" },
              },
              required: ["diagnosis", "repaired_json_string"],
              additionalProperties: false,
            },
          },
        },
      },
      { signal: controller.signal }
    );

    const content = completion.choices[0]?.message?.content;
    if (!content) throw new Error("Groq returned an empty response.");

    const parsed: unknown = JSON.parse(content);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as Record<string, unknown>).diagnosis !== "string" ||
      typeof (parsed as Record<string, unknown>).repaired_json_string !== "string"
    ) {
      throw new Error("Groq response did not match the expected shape.");
    }

    const repairedRaw = (parsed as { repaired_json_string: string }).repaired_json_string;
    const repaired: unknown = JSON.parse(repairedRaw);
    if (!repaired || typeof repaired !== "object" || Array.isArray(repaired)) {
      throw new Error("Groq repaired payload is not a JSON object.");
    }

    return {
      diagnosis: (parsed as { diagnosis: string }).diagnosis,
      repaired: repaired as JsonObject,
    };
  } finally {
    clearTimeout(timer);
  }
}
