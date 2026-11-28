import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-server";
import type { ExpectedSchema } from "@/lib/repair";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9-]+$/;

/** GET /api/routes — list all routes, newest first. */
export async function GET() {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("routes")
      .select("id, slug, target_url, expected_schema, created_at")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return NextResponse.json({ routes: data ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not list routes." },
      { status: 500 }
    );
  }
}

/**
 * POST /api/routes — create a route.
 * Body: { slug, target_url, expected_schema }
 * slug must match [a-z0-9-]; target_url must be http(s); expected_schema
 * must be a JSON object (a JSON Schema object with "properties" is ideal).
 */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be valid JSON." }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const slug = typeof input.slug === "string" ? input.slug.trim().toLowerCase() : "";
  const targetUrl = typeof input.target_url === "string" ? input.target_url.trim() : "";
  const expectedSchema = input.expected_schema as ExpectedSchema | undefined;

  if (!slug || !SLUG_RE.test(slug)) {
    return NextResponse.json(
      { error: 'slug is required and must match [a-z0-9-] (lowercase, hyphens only).' },
      { status: 400 }
    );
  }
  let url: URL;
  try {
    url = new URL(targetUrl);
  } catch {
    return NextResponse.json({ error: "target_url must be a valid URL." }, { status: 400 });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return NextResponse.json(
      { error: "target_url must start with http:// or https://." },
      { status: 400 }
    );
  }
  if (!expectedSchema || typeof expectedSchema !== "object" || Array.isArray(expectedSchema)) {
    return NextResponse.json(
      { error: "expected_schema is required and must be a JSON object." },
      { status: 400 }
    );
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("routes")
      .insert({ slug, target_url: targetUrl, expected_schema: expectedSchema })
      .select("id, slug, target_url, expected_schema, created_at")
      .single();
    if (error) {
      if (error.code === "23505") {
        return NextResponse.json(
          { error: `A route with slug "${slug}" already exists.` },
          { status: 409 }
        );
      }
      throw error;
    }
    return NextResponse.json({ route: data }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not create route." },
      { status: 500 }
    );
  }
}
