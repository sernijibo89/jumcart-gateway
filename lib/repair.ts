/**
 * Deterministic (no-AI) payload repair.
 *
 * Rules, in order:
 *  1. Rename keys to match expected_schema, by case / underscore / dash /
 *     camel-vs-snake-insensitive matching. "amt" is a known alias of
 *     "amount" (and any key that is a strict prefix of a schema key, or
 *     vice versa, is treated as an alias only when the match is unique).
 *  2. Coerce types to what the schema asks for: stringified numbers
 *     ("50000" -> 50000), string booleans ("true" -> true), numbers to
 *     strings when the schema wants a string.
 *  3. Never invent business values. If a required field is missing and
 *     cannot be derived from the incoming payload, it stays missing and
 *     the diagnosis says so plainly.
 */

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type SchemaProperty = {
  type?: string;
  properties?: Record<string, SchemaProperty>;
  required?: string[];
};

export type ExpectedSchema = {
  type?: string;
  required?: string[];
  properties?: Record<string, SchemaProperty>;
};

export type RepairResult = {
  repaired: JsonObject;
  /** True when every required field is present with the right type. */
  valid: boolean;
  changed: boolean;
  missing: string[];
  notes: string[];
};

const KNOWN_ALIASES: Record<string, string> = {
  amt: "amount",
  amtpaid: "amount",
  total: "amount",
  ref: "reference",
  txref: "reference",
  txnref: "reference",
  transactionref: "reference",
  email: "customer_email",
  customeremail: "customer_email",
  custemail: "customer_email",
  cur: "currency",
};

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

/** Find the schema key that an incoming key most likely means, or null. */
function matchSchemaKey(
  incoming: string,
  schemaKeys: string[]
): string | null {
  const alias = KNOWN_ALIASES[normalizeKey(incoming)];
  if (alias && schemaKeys.includes(alias)) return alias;

  const exact = schemaKeys.find((k) => normalizeKey(k) === normalizeKey(incoming));
  if (exact) return exact;

  // Unique prefix match, e.g. "amount" vs "amt" is already handled above;
  // "pay" is not enough on its own, so require a 3+ char shared prefix
  // and a single candidate.
  const norm = normalizeKey(incoming);
  if (norm.length >= 3) {
    const candidates = schemaKeys.filter(
      (k) => normalizeKey(k).startsWith(norm) || norm.startsWith(normalizeKey(k))
    );
    if (candidates.length === 1) return candidates[0];
  }
  return null;
}

function coerceValue(value: JsonValue, want: string): JsonValue {
  if (want === "number" || want === "integer") {
    if (typeof value === "number" && Number.isFinite(value)) {
      return want === "integer" ? Math.trunc(value) : value;
    }
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value.trim());
      if (Number.isFinite(n)) return want === "integer" ? Math.trunc(n) : n;
    }
    return value;
  }
  if (want === "boolean") {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
      if (value.toLowerCase() === "true") return true;
      if (value.toLowerCase() === "false") return false;
    }
    return value;
  }
  if (want === "string") {
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    return value;
  }
  return value;
}

function typeMatches(value: JsonValue, want: string | undefined): boolean {
  if (!want) return true;
  if (want === "number") return typeof value === "number" && Number.isFinite(value);
  if (want === "integer") return typeof value === "number" && Number.isInteger(value);
  if (want === "string") return typeof value === "string";
  if (want === "boolean") return typeof value === "boolean";
  if (want === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
  if (want === "array") return Array.isArray(value);
  return true;
}

export function validateAgainstSchema(
  payload: JsonObject,
  schema: ExpectedSchema
): { valid: boolean; missing: string[]; wrongType: string[] } {
  const missing: string[] = [];
  const wrongType: string[] = [];
  const properties = schema.properties ?? {};
  for (const key of schema.required ?? []) {
    if (!(key in payload) || payload[key] === null || payload[key] === undefined) {
      missing.push(key);
    }
  }
  for (const [key, prop] of Object.entries(properties)) {
    if (key in payload && payload[key] !== null && payload[key] !== undefined) {
      if (!typeMatches(payload[key], prop.type)) wrongType.push(key);
    }
  }
  return { valid: missing.length === 0 && wrongType.length === 0, missing, wrongType };
}

export function deterministicRepair(
  incoming: JsonObject,
  schema: ExpectedSchema
): RepairResult {
  const properties = schema.properties ?? {};
  const schemaKeys = Object.keys(properties);
  const notes: string[] = [];
  const repaired: JsonObject = {};
  let changed = false;

  for (const [inKey, inValue] of Object.entries(incoming)) {
    const targetKey = matchSchemaKey(inKey, schemaKeys);
    if (!targetKey) {
      // Unknown key: keep it only if the schema has no properties at all.
      // Otherwise drop it and say so — the destination rejects unknowns.
      if (schemaKeys.length === 0) repaired[inKey] = inValue;
      else {
        changed = true;
        notes.push(`Dropped unknown key "${inKey}".`);
      }
      continue;
    }
    const want = properties[targetKey]?.type;
    const coerced = coerceValue(inValue, want ?? "");
    if (targetKey !== inKey) {
      changed = true;
      notes.push(`Renamed key "${inKey}" to "${targetKey}".`);
    }
    if (coerced !== inValue) {
      changed = true;
      notes.push(
        `Coerced "${targetKey}" from ${JSON.stringify(inValue)} to ${JSON.stringify(coerced)}.`
      );
    }
    repaired[targetKey] = coerced;
  }

  const check = validateAgainstSchema(repaired, schema);
  for (const key of check.missing) {
    notes.push(
      `Required field "${key}" is missing and cannot be derived from the payload — not invented.`
    );
  }
  for (const key of check.wrongType) {
    notes.push(
      `Field "${key}" still has the wrong type and could not be coerced safely.`
    );
  }

  return { repaired, valid: check.valid, changed, missing: check.missing, notes };
}

/** Try to salvage a body that is not valid JSON (trailing commas, single quotes). */
export function tryFixMalformedJson(raw: string): JsonObject | null {
  const attempts = [
    raw,
    raw.replace(/,\s*([}\]])/g, "$1"),
    raw.replace(/'/g, '"'),
  ];
  for (const attempt of attempts) {
    try {
      const parsed: unknown = JSON.parse(attempt);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as JsonObject;
      }
    } catch {
      // try the next fix
    }
  }
  return null;
}
