"use client";

import { useCallback, useEffect, useState } from "react";
import type { WebhookEventRow } from "@/lib/supabase-server";

type SimulateResult = {
  status: "delivered" | "healed_delivered" | "failed";
  initial_status_code: number | null;
  final_status_code: number | null;
  ai_diagnosis: string | null;
  repaired_payload: Record<string, unknown> | null;
  raw_payload: Record<string, unknown> | null;
  latency_ms: number;
  error?: string;
};

const BROKEN_PAYLOAD = {
  amt: "50000",
  currency: "NGN",
  reference: "OPAY-2026-0001",
  customer_email: "buyer@example.com",
};

const DEFAULT_SCHEMA = JSON.stringify(
  {
    type: "object",
    required: ["amount", "currency", "reference", "customer_email"],
    properties: {
      amount: { type: "number" },
      currency: { type: "string" },
      reference: { type: "string" },
      customer_email: { type: "string" },
    },
  },
  null,
  2
);

function statusBadge(status: string) {
  if (status === "delivered")
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";
  if (status === "healed_delivered")
    return "bg-amber-500/15 text-amber-300 border-amber-500/40";
  return "bg-red-500/15 text-red-300 border-red-500/40";
}

export default function GatewayPlayground() {
  const [events, setEvents] = useState<WebhookEventRow[]>([]);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [result, setResult] = useState<SimulateResult | null>(null);
  const [simulateError, setSimulateError] = useState<string | null>(null);

  const [slug, setSlug] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [schemaText, setSchemaText] = useState(DEFAULT_SCHEMA);
  const [routeMessage, setRouteMessage] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const loadEvents = useCallback(async () => {
    try {
      const res = await fetch("/api/gateway-events");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not load events.");
      setEvents(data.events ?? []);
      setEventsError(null);
    } catch (err) {
      setEventsError(err instanceof Error ? err.message : "Could not load events.");
    }
  }, []);

  useEffect(() => {
    loadEvents();
    const id = setInterval(loadEvents, 10000);
    return () => clearInterval(id);
  }, [loadEvents]);

  async function runSimulation() {
    setSimulating(true);
    setResult(null);
    setSimulateError(null);
    try {
      const res = await fetch("/api/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "opay-webhook-test", broken_payload: BROKEN_PAYLOAD }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Simulation failed.");
      setResult(data as SimulateResult);
      await loadEvents();
    } catch (err) {
      setSimulateError(err instanceof Error ? err.message : "Simulation failed.");
    } finally {
      setSimulating(false);
    }
  }

  async function createRoute(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setRouteMessage(null);
    try {
      const expectedSchema = JSON.parse(schemaText) as Record<string, unknown>;
      const res = await fetch("/api/routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, target_url: targetUrl, expected_schema: expectedSchema }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not create route.");
      setRouteMessage(`Route "${data.route.slug}" created. Gateway URL: /api/gateway/${data.route.slug}`);
      setSlug("");
      setTargetUrl("");
    } catch (err) {
      setRouteMessage(err instanceof Error ? err.message : "Could not create route.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <main className="mx-auto max-w-6xl px-5 py-10 sm:px-8">
      {/* Hero */}
      <header className="rounded-3xl border border-emerald-500/20 bg-gradient-to-b from-emerald-500/10 to-transparent p-8 sm:p-12">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-emerald-400">
          JumcartFlow · jumcart.com
        </p>
        <h1 className="mt-4 max-w-2xl text-4xl font-bold leading-tight sm:text-5xl">
          Webhooks that heal themselves.
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-zinc-300">
          JumcartFlow sits between webhook senders and your endpoints. When a
          webhook fails with a 4xx or 5xx, it diagnoses the failure, repairs
          the payload — without ever inventing business data — and replays it.
          No manual replay. No lost transactions.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a
            href="#playground"
            className="rounded-full bg-emerald-500 px-6 py-3 font-semibold text-black hover:bg-emerald-400"
          >
            Try the live playground
          </a>
          <a
            href="#audit"
            className="rounded-full border border-zinc-700 px-6 py-3 font-semibold text-zinc-100 hover:border-emerald-500"
          >
            See the audit feed
          </a>
        </div>
        <p className="mt-6 rounded-xl bg-black/40 px-4 py-3 font-mono text-sm text-emerald-300">
          POST /api/gateway/[slug]
        </p>
        <p className="mt-3 text-sm text-zinc-400">
          Example: POST /api/gateway/opay-webhook-test — send any webhook
          payload, and JumcartFlow forwards it, heals it if it fails, and logs
          every step.
        </p>
      </header>

      {/* How it works */}
      <section className="mt-10 grid gap-4 sm:grid-cols-3">
        {[
          ["1 · Intercept", "The gateway forwards your webhook to its destination. A 2xx is logged as delivered."],
          ["2 · Diagnose & repair", "On a 4xx/5xx, deterministic repair runs first, then Groq AI (llama-3.3-70b-versatile, temperature 0). Keys are renamed, types are coerced, nothing is invented."],
          ["3 · Replay & log", "The healed payload is replayed with X-Jumcart-Healed: true, and the full audit trail lands in the feed below."],
        ].map(([title, body]) => (
          <div key={title} className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
            <h3 className="font-semibold text-emerald-300">{title}</h3>
            <p className="mt-2 text-sm text-zinc-300">{body}</p>
          </div>
        ))}
      </section>

      {/* Playground */}
      <section id="playground" className="mt-10 rounded-3xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8">
        <h2 className="text-2xl font-bold">Live Webhook Playground</h2>
        <p className="mt-2 text-zinc-300">
          One click fires a broken OPay-style payload at the{" "}
          <code className="text-emerald-300">opay-webhook-test</code> route:
          the key is <code className="text-amber-300">amt</code> instead of{" "}
          <code className="text-emerald-300">amount</code>, and the amount is
          a string, <code className="text-amber-300">&quot;50000&quot;</code>,
          not a number. The destination rejects it with 400 — then watch
          JumcartFlow heal it and deliver it.
        </p>
        <pre className="mt-4 overflow-x-auto rounded-xl bg-black/60 p-4 font-mono text-sm text-zinc-200">
          {JSON.stringify(BROKEN_PAYLOAD, null, 2)}
        </pre>
        <button
          onClick={runSimulation}
          disabled={simulating}
          className="mt-5 rounded-full bg-emerald-500 px-6 py-3 font-semibold text-black hover:bg-emerald-400 disabled:opacity-50"
        >
          {simulating ? "Firing broken webhook…" : "Fire the broken webhook"}
        </button>
        {simulateError && <p className="mt-4 text-red-300">{simulateError}</p>}
        {result && (
          <div className="mt-6 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className={`rounded-full border px-3 py-1 text-sm font-semibold ${statusBadge(result.status)}`}>
                {result.status}
              </span>
              <span className="font-mono text-lg">
                {result.initial_status_code ?? "—"} → {result.final_status_code ?? "—"}
              </span>
              <span className="text-sm text-zinc-400">{result.latency_ms} ms</span>
            </div>
            {result.ai_diagnosis && (
              <div className="rounded-xl bg-black/50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Diagnosis</p>
                <p className="mt-1 text-sm text-zinc-200">{result.ai_diagnosis}</p>
              </div>
            )}
            {result.repaired_payload && (
              <div className="rounded-xl bg-black/50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Repaired payload</p>
                <pre className="mt-1 overflow-x-auto font-mono text-sm text-emerald-300">
                  {JSON.stringify(result.repaired_payload, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Audit feed */}
      <section id="audit" className="mt-10 rounded-3xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-bold">Live Audit Feed</h2>
          <button onClick={loadEvents} className="rounded-full border border-zinc-700 px-4 py-2 text-sm hover:border-emerald-500">
            Refresh
          </button>
        </div>
        {eventsError && <p className="mt-4 text-red-300">{eventsError}</p>}
        {events.length === 0 && !eventsError && (
          <p className="mt-4 text-zinc-400">
            No events yet. Fire the broken webhook above — the first event will
            appear here within seconds.
          </p>
        )}
        <ul className="mt-4 space-y-3">
          {events.map((ev) => (
            <li key={ev.id} className="rounded-xl border border-zinc-800 bg-black/40 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${statusBadge(ev.status)}`}>
                  {ev.status}
                </span>
                <span className="font-mono text-sm text-emerald-300">{ev.route_slug}</span>
                <span className="font-mono text-sm">
                  {ev.initial_status_code ?? "—"} → {ev.final_status_code ?? "—"}
                </span>
                <span className="text-sm text-zinc-400">{ev.latency_ms ?? "—"} ms</span>
                <span className="ml-auto text-xs text-zinc-500">
                  {new Date(ev.created_at).toLocaleString()}
                </span>
              </div>
              {ev.ai_diagnosis && (
                <p className="mt-2 text-sm text-zinc-300">{ev.ai_diagnosis}</p>
              )}
            </li>
          ))}
        </ul>
      </section>

      {/* Route creation */}
      <section className="mt-10 rounded-3xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8">
        <h2 className="text-2xl font-bold">Create a route</h2>
        <p className="mt-2 text-zinc-300">
          Add a new slug, its destination URL, and the JSON schema the
          destination expects. JumcartFlow will heal payloads toward that
          schema.
        </p>
        <form onSubmit={createRoute} className="mt-5 space-y-4">
          <div>
            <label htmlFor="slug" className="text-sm font-semibold">Slug</label>
            <input
              id="slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="stripe-test"
              className="mt-1 w-full rounded-xl border border-zinc-700 bg-black/50 px-4 py-3 font-mono text-sm outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label htmlFor="target" className="text-sm font-semibold">Target URL</label>
            <input
              id="target"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              placeholder="https://your-app.com/api/webhooks/stripe"
              className="mt-1 w-full rounded-xl border border-zinc-700 bg-black/50 px-4 py-3 font-mono text-sm outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label htmlFor="schema" className="text-sm font-semibold">Expected schema (JSON)</label>
            <textarea
              id="schema"
              value={schemaText}
              onChange={(e) => setSchemaText(e.target.value)}
              rows={10}
              className="mt-1 w-full rounded-xl border border-zinc-700 bg-black/50 px-4 py-3 font-mono text-sm outline-none focus:border-emerald-500"
            />
          </div>
          <button
            type="submit"
            disabled={creating}
            className="rounded-full bg-emerald-500 px-6 py-3 font-semibold text-black hover:bg-emerald-400 disabled:opacity-50"
          >
            {creating ? "Creating…" : "Create route"}
          </button>
          {routeMessage && <p className="text-sm text-zinc-200">{routeMessage}</p>}
        </form>
      </section>

      <footer className="mt-10 pb-6 text-center text-sm text-zinc-500">
        JumcartFlow — self-healing webhook gateway. Built on Next.js, Supabase
        and Groq, on free tiers. No invented data, ever.
      </footer>
    </main>
  );
}
