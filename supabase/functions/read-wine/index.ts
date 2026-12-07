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
const MARKETS: Record<string, { cur: string; where: string }> = {
  US: { cur: "USD", where: "typical US retail price in US dollars" },
  NL: { cur: "EUR", where: "typical retail price in the Netherlands in euros (supermarkets like Albert Heijn and Jumbo, chains like Gall & Gall, and Dutch wine shops), including VAT" },
};
const prompt = (m: { where: string }) => `This is a photo of a wine bottle or label. Read it and reply with only JSON in this shape:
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
 "peak_from": integer or null,    // first year it's at its best
 "peak_until": integer or null,   // last year it's at its best
 "est_price": number or null,     // see rules
 "bottle_ml": integer or null,    // bottle size from the label, e.g. 375, 750, 1500
 "pairings": string or null,      // 2-4 foods it goes well with, comma separated, e.g. "Steak, lamb, aged cheddar"
 "body": 1-5 or null,             // 1 light ... 5 full
 "sweetness": 1-5 or null,        // 1 bone dry, 2 dry, 3 off-dry, 4 medium sweet, 5 sweet
 "tannin": 1-5 or null,           // reds only: 1 soft ... 5 very firm; null for whites, rosé and sparkling
 "confidence": "high", "medium" or "low",
 "label_box": {"x": number, "y": number, "w": number, "h": number} or null
}
Rules:
- Only use what the label shows, plus well-known facts about the producer or appellation. Don't guess a vintage that isn't visible.
- drink_from and drink_until are a typical window for this kind of wine and vintage. peak_from and peak_until are the narrower stretch inside that window when it's at its best. For non-vintage wines meant to be drunk young (most sparkling, rosé and simple whites), give a short window starting this year (${new Date().getFullYear()}). Otherwise leave them null if there's no vintage.
- Don't include critic scores.
- est_price: the ${m.where}, for one 750 ml bottle of this wine and vintage today, based on what you know about it. Don't convert from another country's price. Use null if you have no real idea; don't guess wildly.
- label_box is the front label on the bottle (the paper or printed label with the wine's name), as fractions of the photo's width and height: x and y are the top-left corner, w and h the size, all between 0 and 1. Include the whole label with nothing cut off. If you can't tell where it is, use null.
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

  let body: { mode?: string; market?: string; wine?: Record<string, unknown>; image?: string; mediaType?: string };
  try { body = await req.json(); } catch (_) { return json({ error: "bad_request" }, 400); }
  const image = String(body.image ?? "");
  const mediaType = /^image\/(jpeg|png|webp)$/.test(body.mediaType ?? "") ? body.mediaType : "image/jpeg";
  const estimate = body.mode === "estimate" || body.mode === "profile";
  const profile = body.mode === "profile";
  const market = MARKETS[String(body.market || "US").toUpperCase()] ? String(body.market || "US").toUpperCase() : "US";
  const mk = MARKETS[market];
  const w = estimate && body.wine && typeof body.wine === "object" ? body.wine : null;
  const desc = w ? ["producer", "name", "vintage", "appellation", "region", "country", "type"].map(k => w[k] ? `${k}: ${String(w[k]).slice(0, 120)}` : "").filter(Boolean).join("\n") : "";
  if (estimate ? !desc : !image) return json({ error: "bad_request" }, 400);
  if (image.length > 11_000_000) return json({ error: "bad_image" }, 400);

  // same daily caps as receipt scans
  const gate = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/claim_receipt_scan`, {
    method: "POST",
    headers: { "apikey": Deno.env.get("SUPABASE_ANON_KEY") ?? "", "Authorization": req.headers.get("Authorization") ?? "", "Content-Type": "application/json" },
    body: "{}",
  });
  const verdict = gate.ok ? await gate.json() : "gate_error";
  if (verdict !== "ok") return json({ error: verdict }, verdict === "gate_error" ? 503 : 429);

  const content = profile
    ? [{ type: "text", text: `For this wine, reply with only JSON: {"pairings": "2-4 foods it goes well with, comma separated" or null, "body": 1-5 (1 light, 5 full) or null, "sweetness": 1-5 (1 bone dry, 2 dry, 3 off-dry, 4 medium sweet, 5 sweet) or null, "tannin": 1-5 (reds only, 1 soft, 5 very firm; null for whites, rosé and sparkling) or null}. Use what's typical for this wine; use null where you have no idea.\n\n${desc}` }]
    : estimate
    ? [{ type: "text", text: `Estimate the ${mk.where} for one 750 ml bottle of this wine today. Don't convert from another country's price. Reply with only JSON: {"est_price": number or null}. Use null if you have no real idea; don't guess wildly.\n\n${desc}` }]
    : [{ type: "text", text: prompt(mk) }, { type: "image_url", image_url: { url: `data:${mediaType};base64,${image}` } }];
  const res = await fetch("https://api.meta.ai/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("META_MODEL") || "muse-spark-1.3",
      messages: [{ role: "user", content }],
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
  // keep only a sensible box: inside the photo and not a tiny sliver
  const box = (v: any) => {
    if (!v || typeof v !== "object") return null;
    let [x, yy, w, h] = [v.x, v.y, v.w, v.h].map(Number);
    if (![x, yy, w, h].every(isFinite)) return null;
    if ([x, yy, w, h].some(n => n > 1.5)) [x, yy, w, h] = [x / 1000, yy / 1000, w / 1000, h / 1000]; // some models answer in 0-1000
    x = Math.max(0, x); yy = Math.max(0, yy); w = Math.min(1 - x, w); h = Math.min(1 - yy, h);
    return w > 0.08 && h > 0.08 ? { x, y: yy, w, h } : null;
  };
  const price = (v: unknown) => { const n = Number(v); return isFinite(n) && n >= 3 && n <= 50000 ? Math.round(n * 100) / 100 : null; };
  const lvl = (v: unknown) => { const n = Math.round(Number(v)); return n >= 1 && n <= 5 ? n : null; };
  const ml = (v: unknown) => { const n = Math.round(Number(v)); return n >= 100 && n <= 30000 ? n : null; };
  const style = { pairings: s(data.pairings, 300), body: lvl(data.body), sweetness: lvl(data.sweetness), tannin: lvl(data.tannin) };
  if (profile) return json(style);
  const est = price(data.est_price ?? data.est_price_usd);
  if (estimate) return json({ est_price: est, est_currency: est == null ? null : mk.cur });
  const type = TYPES.split(", ").includes(String(data.type)) ? data.type : "red";
  return json({
    producer: s(data.producer, 120), name: s(data.name, 160), vintage: y(data.vintage), type,
    country: s(data.country, 60), region: s(data.region, 80), appellation: s(data.appellation, 100), grapes: s(data.grapes, 160),
    drink_from: y(data.drink_from), drink_until: y(data.drink_until), peak_from: y(data.peak_from), peak_until: y(data.peak_until), confidence: s(data.confidence, 10),
    label_box: box(data.label_box), bottle_ml: ml(data.bottle_ml), ...style, est_price: est, est_currency: est == null ? null : mk.cur,
  });
});
