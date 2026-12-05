// Reads a photo of a wine label and returns the wine's details, plus a suggested drinking window.
// Secret: META_API_KEY. Optional: META_MODEL (default muse-spark-1.3). Uses the same daily caps as receipts.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const TYPES = "red, white, rose, sparkling, dessert, fortified, orange, other";
const PROMPT = `This is a photo of a wine bottle or label. Read it and reply with only JSON in this shape:
{
 "producer": string or null,      // winery or house, as on the label
 "name": string or null,          // cuvee or wine name; null if the label only shows the producer and appellation
 "vintage": integer or null,      // null for non-vintage (NV)
 "type": one of [${TYPES}],
 "country": string or null,       // in English, e.g. "France"
 "region": string or null,        // e.g. "Bordeaux", "Napa Valley", "Rioja"
 "appellation": string or null,   // e.g. "Pauillac", "Barolo DOCG"
 "grapes": string or null,        // e.g. "Cabernet Sauvignon, Merlot"; you may infer the usual grapes for the appellation
 "drink_from": integer or null,   // year the wine is likely ready to drink
 "drink_until": integer or null,  // year it's likely past its best
 "confidence": "high", "medium" or "low"
}
Rules:
- Only use what the label shows, plus well-known facts about the producer or appellation. Don't guess a vintage that isn't visible.
- drink_from and drink_until are a typical window for this kind of wine and vintage. Leave them null if there's no vintage.
- Don't include critic scores or prices.
- If there's no wine label in the photo, reply {"error": "no_wine"}.`;

function parseJson(text: string) {
  try { return JSON.parse(text); } catch (_) { /* fall through */ }
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch (_) { /* fall through */ } }
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(text.slice(a, b + 1)); } catch (_) { /* fall through */ } }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const key = Deno.env.get("META_API_KEY");
  if (!key) return json({ error: "not_configured" }, 503);

  let body: { image?: string; mediaType?: string };
  try { body = await req.json(); } catch (_) { return json({ error: "bad_request" }, 400); }
  const image = String(body.image ?? "");
  const mediaType = /^image\/(jpeg|png|webp)$/.test(body.mediaType ?? "") ? body.mediaType : "image/jpeg";
  if (!image) return json({ error: "bad_request" }, 400);
  if (image.length > 11_000_000) return json({ error: "bad_image" }, 400);

  // same daily caps as receipt scans
  const gate = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/claim_receipt_scan`, {
    method: "POST",
    headers: { "apikey": Deno.env.get("SUPABASE_ANON_KEY") ?? "", "Authorization": req.headers.get("Authorization") ?? "", "Content-Type": "application/json" },
    body: "{}",
  });
  const verdict = gate.ok ? await gate.json() : "gate_error";
  if (verdict !== "ok") return json({ error: verdict }, verdict === "gate_error" ? 503 : 429);

  const res = await fetch("https://api.meta.ai/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("META_MODEL") || "muse-spark-1.3",
      messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, { type: "image_url", image_url: { url: `data:${mediaType};base64,${image}` } }] }],
      response_format: { type: "json_object" }, temperature: 0.1,
    }),
  });
  if (!res.ok) {
    console.error("muse error", res.status, (await res.text()).slice(0, 500));
    return json({ error: res.status === 429 ? "rate_limited" : "upstream" }, res.status === 429 ? 429 : 502);
  }
  const out = await res.json();
  const raw = out?.choices?.[0]?.message?.content ?? "";
  const data = parseJson(typeof raw === "string" ? raw : JSON.stringify(raw));
  if (data?.error === "no_wine") return json({ error: "no_wine" }, 422);
  if (!data || typeof data !== "object") {
    console.error("unparseable", String(raw).slice(0, 300));
    return json({ error: "invalid_json" }, 422);
  }
  const s = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  const y = (v: unknown) => { const x = parseInt(String(v)); return x >= 1800 && x <= 2200 ? x : null; };
  const type = TYPES.split(", ").includes(String(data.type)) ? data.type : "red";
  return json({
    producer: s(data.producer, 120), name: s(data.name, 160), vintage: y(data.vintage), type,
    country: s(data.country, 60), region: s(data.region, 80), appellation: s(data.appellation, 100), grapes: s(data.grapes, 160),
    drink_from: y(data.drink_from), drink_until: y(data.drink_until), confidence: s(data.confidence, 10),
  });
});
