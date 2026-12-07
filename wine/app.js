/* Our Wine Cellar: a shared list of the bottles on our shelf.
   Data lives in Supabase (wine_cellars, wine_members, wines, wine_events). Writes go through RPCs
   so the bottle count and the history always agree. Label photos are read by the read-wine function. */
"use strict";
const cfg = window.GD_CONFIG || {};
const sb = window.supabase && cfg.supabaseUrl ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey) : null;
const app = document.getElementById("app");
const YEAR = new Date().getFullYear();

const TYPES = [
  { id: "red", name: "Red", color: "var(--t-red)" }, { id: "white", name: "White", color: "var(--t-white)" },
  { id: "rose", name: "Rosé", color: "var(--t-rose)" }, { id: "sparkling", name: "Sparkling", color: "var(--t-sparkling)" },
  { id: "dessert", name: "Dessert", color: "var(--t-dessert)" }, { id: "fortified", name: "Fortified", color: "var(--t-fortified)" },
  { id: "orange", name: "Orange", color: "var(--t-orange)" }, { id: "other", name: "Other", color: "var(--t-other)" }
];
// chart order keeps neighbouring colors easy to tell apart (checked for color blindness)
const CHART_ORDER = ["red", "sparkling", "white", "rose", "dessert", "fortified", "orange", "other"];
const SIZES = [[187, "Split (187 ml)"], [375, "Half bottle (375 ml)"], [500, "500 ml"], [750, "Standard (750 ml)"], [1000, "1 L"], [1500, "Magnum (1.5 L)"], [3000, "Double magnum (3 L)"]];
const sizeShort = ml => ({ 187: "Split", 375: "Half bottle", 1500: "Magnum", 3000: "Double magnum" }[ml] || (ml >= 1000 ? `${ml / 1000} L` : `${ml} ml`));
const STYLE = {
  body: { label: "Body", words: ["Light", "Light-medium", "Medium", "Medium-full", "Full"], suffix: " body" },
  sweetness: { label: "Sweetness", words: ["Bone dry", "Dry", "Off-dry", "Medium sweet", "Sweet"], suffix: "" },
  tannin: { label: "Tannin", words: ["Soft", "Light", "Medium", "Firm", "Very firm"], suffix: " tannins" }
};
const styleLine = w => ["body", "sweetness", "tannin"].filter(k => w[k]).map(k => STYLE[k].words[w[k] - 1] + STYLE[k].suffix).join(" · ");
const isSaved = w => !!(w.save_for && w.save_for.trim());
const typeOf = id => TYPES.find(t => t.id === id) || TYPES[TYPES.length - 1];
const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "CHF", "MXN"];
// show values in dollars or euros; rates are per 1 USD (ECB rates via frankfurter, cached a day; rough fallback if offline)
let RATES = { USD: 1, EUR: 0.86, GBP: 0.75, CAD: 1.38, AUD: 1.52, CHF: 0.80, MXN: 18.5 };
const VIEW_CURS = ["USD", "EUR"];
function guessViewCur() {
  try { const c = localStorage.getItem("wine.cur"); if (VIEW_CURS.includes(c)) return c; } catch (e) {}
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  return tz.startsWith("Europe/") ? "EUR" : "USD";
}
async function loadRates() {
  try {
    const c = JSON.parse(localStorage.getItem("wine.rates") || "null");
    if (c && Date.now() - c.at < 864e5) { RATES = { ...RATES, ...c.rates }; return; }
  } catch (e) {}
  try {
    const r = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=" + CURRENCIES.filter(c => c !== "USD").join(","));
    if (!r.ok) return;
    const j = await r.json();
    if (j && j.rates && j.rates.EUR) { RATES = { ...RATES, ...j.rates, USD: 1 }; try { localStorage.setItem("wine.rates", JSON.stringify({ at: Date.now(), rates: RATES })); } catch (e) {} render(); }
  } catch (e) { /* keep fallback */ }
}
const conv = (n, from) => n == null ? null : Number(n) / (RATES[from || "USD"] || 1) * (RATES[S.cur] || 1);

const S = {
  user: null, loading: true, cellars: [], cellar: null, members: [], wines: [], events: [], photos: {},
  q: "", type: "all", country: "all", sort: "window", cur: guessViewCur(), showEmpty: false, modal: null, add: null, msg: "", busy: false
};

/* ---------- helpers ---------- */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n, cur = "USD") => n == null || n === "" ? "" : new Intl.NumberFormat(undefined, { style: "currency", currency: cur, maximumFractionDigits: Number(n) % 1 ? 2 : 0 }).format(n);
const fmtDate = d => d ? new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const titleOf = w => [w.producer, w.name].filter(Boolean).join(" ") || "Unnamed wine";
const whereOf = w => [w.appellation || w.region, w.country].filter(Boolean).join(", ");
const stars = (r, size) => r ? `<span class="stars"${size ? ` style="font-size:${size}px"` : ""} aria-label="${r} out of 5">${"★".repeat(Math.round(r))}<span class="off">${"★".repeat(5 - Math.round(r))}</span></span>` : "";
const memberName = id => { const m = S.members.find(x => x.user_id === id); return id === S.user?.id ? "You" : (m?.name || "Someone").split(" ")[0]; };
const ERR = {
  not_enough: "There aren't that many bottles left.", bad_code: "That invite code doesn't match a cellar.", cellar_full: "That cellar is full.",
  sign_in_required: "Please sign in with Google first.", not_found: "That wine isn't in your cellar.", bad_qty: "Check the number of bottles.",
  no_wine: "Couldn't find a wine label in that photo. Try a closer, straighter shot.", user_limit: "Daily photo limit reached. You can still enter it by hand.",
  site_limit: "Daily photo limit reached. You can still enter it by hand.", guest_limit: "Daily photo limit reached. You can still enter it by hand.",
  rate_limited: "The label reader is busy. Try again in a minute.",
  no_profile: "Couldn't come up with a pairing for this one. You can type one in under Edit details.",
  no_estimate: "Couldn't find a reasonable price for this one. You can type one in under Edit details."
};
const errMsg = e => { const m = e?.code && ERR[e.code] ? e.code : (e?.message || ""); return ERR[m] || Object.entries(ERR).find(([k]) => m.includes(k))?.[1] || "Something went wrong. Try again."; };

function ratingOf(wineId) {
  const r = S.events.filter(e => e.wine_id === wineId && e.kind === "opened" && e.rating);
  return r.length ? r.reduce((a, e) => a + e.rating, 0) / r.length : null;
}
// ranks drive "drink soonest": 0 past window, 1 drink now (past peak or ending soon), 1.5 at its best, 2 ready, 3 not yet
function windowOf(w) {
  const f = w.drink_from, u = w.drink_until, pf = w.peak_from, pu = w.peak_until;
  if (!f && !u && !pf && !pu) return null;
  if (u && YEAR > u) return { cls: "warn", text: `Past its window (${u})`, rank: 0 };
  if (pu && YEAR > pu) return { cls: "warn", text: u ? `Past its best, drink by ${u}` : "Past its best", rank: 1 };
  if (u && u - YEAR <= 1 && !(pu && pu >= u)) return { cls: "warn", text: `Drink by ${u}`, rank: 1 };
  if (pf && pu && YEAR >= pf) return { cls: "peak", text: pu === YEAR ? `At its best, ${YEAR} is the last good year` : `At its best until ${pu}`, rank: 1.5 };
  if (f && YEAR < f) return { cls: "hold", text: `Hold until ${f}${pf ? `, best ${pf}–${pu || ""}` : ""}`, rank: 3 };
  if (pf && YEAR < pf) return { cls: "ok", text: `Ready, best from ${pf}`, rank: 2 };
  return { cls: "ok", text: u ? `Ready, until ${u}` : "Ready", rank: 2 };
}
// timeline: drinking window as a track, best years darker, a marker for this year
function timeline(w) {
  const f = w.drink_from || w.peak_from, u = w.drink_until || w.peak_until;
  if (!f || !u || u < f) return "";
  const lo = Math.min(f, YEAR) - 1, hi = Math.max(u, YEAR) + 1, span = hi - lo;
  const pos = y => ((y - lo) / span * 100).toFixed(2) + "%";
  const wid = (a, b) => ((b - a + 1) / span * 100).toFixed(2) + "%";
  const pf = w.peak_from, pu = w.peak_until;
  return `<div class="tl" role="img" aria-label="Drinking window ${f} to ${u}${pf ? `, best ${pf} to ${pu}` : ""}, now ${YEAR}">
    <div class="tl-track"><div class="tl-win" style="left:${pos(f)};width:${wid(f, u)}"></div>
      ${pf && pu ? `<div class="tl-peak" style="left:${pos(pf)};width:${wid(pf, pu)}"></div>` : ""}
      <div class="tl-now" style="left:calc(${pos(YEAR)} + ${(0.5 / span * 100).toFixed(2)}%)"><span>${YEAR}</span></div></div>
    <div class="tl-axis"><span>${f}</span>${pf && pu ? `<span class="tl-best">Best ${pf === pu ? pf : `${pf}–${pu}`}</span>` : ""}<span>${u}</span></div></div>`;
}
const ICON = {
  glass: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h10c0 6-2 9-5 9s-5-3-5-9zM12 12v8M8 21h8"/></svg>',
  bottle: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2h4v4c0 1 3 2 3 6v9a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1v-9c0-4 3-5 3-6z"/><path d="M7 13h10"/></svg>',
  back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  camera: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>'
};

/* ---------- data ---------- */
async function loadAll() {
  if (!S.user || S.user.is_anonymous) { S.loading = false; render(); return; }
  const { data: cellars } = await sb.from("wine_cellars").select("*").order("created_at");
  S.cellars = cellars || [];
  let pick = null; try { pick = localStorage.getItem("wine.cellar"); } catch (e) {}
  S.cellar = S.cellars.find(c => c.id === pick) || S.cellars[0] || null;
  if (S.cellar) await loadCellar();
  S.loading = false; render();
}
async function loadCellar() {
  const id = S.cellar.id;
  const [w, e, m] = await Promise.all([
    sb.from("wines").select("*").eq("cellar_id", id),
    sb.from("wine_events").select("*").eq("cellar_id", id).order("happened_on", { ascending: false }).order("id", { ascending: false }).limit(1000),
    sb.from("wine_members").select("*").eq("cellar_id", id)
  ]);
  S.wines = w.data || []; S.events = e.data || []; S.members = m.data || [];
  const need = S.wines.map(x => x.photo_path).filter(p => p && !S.photos[p]);
  if (need.length) {
    const { data } = await sb.storage.from("wine-photos").createSignedUrls(need, 60 * 60 * 6);
    (data || []).forEach(d => { if (d.signedUrl) S.photos[d.path] = d.signedUrl; });
  }
}
async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
}
const myName = () => { const m = S.user?.user_metadata || {}; return m.full_name || m.name || (S.user?.email || "").split("@")[0] || null; };

async function photoBlob(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return await new Promise(res => c.toBlob(res, "image/jpeg", 0.82));
}
// cut the photo down to the label, with a little margin; falls back to the full photo
async function cropTo(blob, box) {
  if (!box) return null;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(blob); });
  const pad = 0.03;
  const x0 = Math.max(0, box.x - pad), y0 = Math.max(0, box.y - pad);
  const x1 = Math.min(1, box.x + box.w + pad), y1 = Math.min(1, box.y + box.h + pad);
  const sw = Math.round((x1 - x0) * img.width), sh = Math.round((y1 - y0) * img.height);
  if (sw < 120 || sh < 120 || (x1 - x0) * (y1 - y0) > 0.92) return null;
  const c = document.createElement("canvas"); c.width = sw; c.height = sh;
  c.getContext("2d").drawImage(img, Math.round(x0 * img.width), Math.round(y0 * img.height), sw, sh, 0, 0, sw, sh);
  return await new Promise(res => c.toBlob(res, "image/jpeg", 0.88));
}
const blobToB64 = b => new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.readAsDataURL(b); });
async function readLabel(blob) {
  const { data, error } = await sb.functions.invoke("read-wine", { body: { image: await blobToB64(blob), mediaType: "image/jpeg", market: market() } });
  if (error) { let code = "upstream"; try { code = (await error.context.json()).error || code; } catch (e) {} throw { code }; }
  return data;
}
async function estimatePrice(w) {
  const wine = { producer: w.producer, name: w.name, vintage: w.vintage, appellation: w.appellation, region: w.region, country: w.country, type: w.type };
  const { data, error } = await sb.functions.invoke("read-wine", { body: { mode: "estimate", market: market(), wine } });
  if (error) { let code = "upstream"; try { code = (await error.context.json()).error || code; } catch (e) {} throw { code }; }
  return data?.est_price != null ? { est_price: data.est_price, est_currency: data.est_currency || "USD" } : null;
}
const market = () => S.cur === "EUR" ? "NL" : "US";
const estIn = w => conv(w.est_price, w.est_currency || "USD") * (Number(w.bottle_ml || 750) / 750);
// how today's estimate compares with what was paid, in the view currency; skipped when they're within 5%
function valueDiff(w) {
  if (w.price == null || w.est_price == null) return "";
  const paid = conv(w.price, w.currency), est = estIn(w), d = est - paid;
  if (!paid || Math.abs(d) / paid < 0.05) return `<div class="small muted">About what you paid</div>`;
  return `<div class="small" style="color:${d > 0 ? "var(--ok)" : "var(--muted)"}">${d > 0 ? "▲" : "▼"} ~${money(Math.round(Math.abs(d)), S.cur)} ${d > 0 ? "more" : "less"} than you paid (${d > 0 ? "+" : "−"}${Math.round(Math.abs(d) / paid * 100)}%)</div>`;
}
const estText = w => w.price == null && w.est_price != null ? `~${money(Math.round(estIn(w)), S.cur)} est.` : "";
async function uploadPhoto(blob) {
  const path = `${S.cellar.id}/${crypto.randomUUID()}.jpg`;
  const { error } = await sb.storage.from("wine-photos").upload(path, blob, { contentType: "image/jpeg" });
  if (error) throw error;
  S.photos[path] = URL.createObjectURL(blob);
  return path;
}
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const findSame = d => S.wines.find(w => norm(w.producer) === norm(d.producer) && norm(w.name) === norm(d.name) && (w.vintage || null) === (Number(d.vintage) || null));

/* ---------- views ---------- */
function header(active) {
  const tab = (h, l, k) => `<a href="${h}" ${active === k ? 'aria-current="page"' : ""}>${l}</a>`;
  return `<header class="top"><a class="brand" href="#/"><span class="mark">${ICON.glass}</span><b class="serif${S.cellar ? " has-tabs" : ""}">${esc(S.cellar?.name || "Our Wine Cellar")}</b></a>
    ${S.cellar ? `<nav class="tabs">${tab("#/", "Cellar", "cellar")}${tab("#/history", "History", "history")}${tab("#/settings", "Settings", "settings")}</nav>` : ""}</header>`;
}

function viewSignIn() {
  return `<div class="hero"><span class="mark" style="width:64px;height:64px;margin:auto">${ICON.glass}</span>
    <h1 class="serif">Our Wine Cellar</h1><p class="muted">Snap a label to add a bottle. Rate it when you open it. Always know what's on the shelf.</p>
    <button class="btn" data-act="google" style="margin-top:14px">Continue with Google</button>
    ${S.msg ? `<p class="err">${esc(S.msg)}</p>` : ""}</div>`;
}

function viewSetup(code) {
  return `${header()}<div class="panel" style="max-width:520px;margin:30px auto">
    <h2 class="serif" style="margin-top:0">${code ? "Join the cellar" : "Set up your cellar"}</h2>
    ${code ? `<p class="muted">You were invited to a shared cellar.</p>
      <form data-form="join"><input class="fi code" name="code" value="${esc(code)}" maxlength="12" style="text-transform:uppercase"><button class="btn block" style="margin-top:12px">Join</button></form>`
    : `<form data-form="create"><label class="small" style="font-weight:600">Name<input class="fi" name="name" value="Our cellar" maxlength="60" style="margin-top:4px"></label>
      <button class="btn block" style="margin-top:12px">Create cellar</button></form>
      <p class="muted small" style="margin:18px 0 8px">Got an invite code instead?</p>
      <form data-form="join" style="display:flex;gap:8px"><input class="fi" name="code" placeholder="Invite code" maxlength="12" style="text-transform:uppercase"><button class="btn ghost">Join</button></form>`}
    ${S.msg ? `<p class="err">${esc(S.msg)}</p>` : ""}
    <p class="muted small" style="margin-bottom:0">Signed in as ${esc(S.user.email || myName() || "")}. <button class="linkbtn" data-act="signout">Sign out</button></p></div>`;
}

function stats() {
  const inStock = S.wines.filter(w => w.qty > 0);
  const bottles = inStock.reduce((a, w) => a + w.qty, 0);
  const paid = inStock.filter(w => w.price != null).reduce((a, w) => a + w.qty * conv(w.price, w.currency), 0);
  const est = inStock.filter(w => w.price == null && w.est_price != null).reduce((a, w) => a + w.qty * estIn(w), 0);
  const unpriced = inStock.filter(w => w.price == null && w.est_price == null);
  const value = paid ? money(Math.round(paid), S.cur) : "–";
  const total = paid || est ? money(Math.round(paid + est), S.cur) : "–";
  const ready = inStock.filter(w => { const x = windowOf(w); return x && x.rank <= 2 && !isSaved(w); }).reduce((a, w) => a + w.qty, 0);
  const soon = inStock.filter(w => { const x = windowOf(w); return x && x.rank <= 1; }).reduce((a, w) => a + w.qty, 0);
  return { bottles, wines: inStock.length, value, est, total, unpriced, ready, soon };
}

// what's on the shelf: one segmented bar by type, or ranked bars by country (bottles, not wines)
function shelfChart() {
  const inStock = S.wines.filter(w => w.qty > 0);
  const total = inStock.reduce((a, w) => a + w.qty, 0);
  if (total < 2) return "";
  const mode = S.chart || "type";
  const pct = n => Math.round(n / total * 100) + "%";
  const tog = `<span class="seg" role="tablist">${[["type", "Type"], ["country", "Country"]].map(([k, l]) => `<button role="tab" data-chart="${k}" aria-selected="${mode === k}">${l}</button>`).join("")}</span>`;
  let body;
  if (mode === "type") {
    const rows = CHART_ORDER.map(id => ({ t: typeOf(id), n: inStock.filter(w => w.type === id).reduce((a, w) => a + w.qty, 0) })).filter(r => r.n);
    body = `<div class="sbar">${rows.map(r => `<button class="sbar-seg" data-type="${r.t.id}" style="flex:${r.n};background:${r.t.color}" title="${r.t.name}: ${r.n} ${r.n === 1 ? "bottle" : "bottles"} (${pct(r.n)})" aria-label="${r.t.name}, ${r.n} bottles"></button>`).join("")}</div>
      <div class="legend">${rows.map(r => `<button class="leg" data-type="${r.t.id}" aria-pressed="${S.type === r.t.id}"><span class="sw" style="background:${r.t.color}"></span>${r.t.name} <b>${r.n}</b> <span class="muted">${pct(r.n)}</span></button>`).join("")}</div>`;
  } else {
    const by = {}; inStock.forEach(w => { const c = w.country || "Unknown"; by[c] = (by[c] || 0) + w.qty; });
    const rows = Object.entries(by).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const max = rows[0][1];
    body = `<div class="hbars">${rows.map(([c, n]) => `<button class="hrow" data-country="${esc(c)}" aria-pressed="${S.country === c}" title="${esc(c)}: ${n} ${n === 1 ? "bottle" : "bottles"} (${pct(n)})">
      <span class="hname">${esc(c)}</span><span class="htrack"><span class="hbar" style="width:${(n / max * 100).toFixed(1)}%"></span></span><span class="hval">${n}</span></button>`).join("")}</div>`;
  }
  return `<section class="panel shelf"><div class="shelf-head"><h2 class="serif">On the shelf</h2>${tog}</div>${body}
    <div class="muted small" style="margin-top:6px">${total} bottles. Tap to filter${S.type !== "all" || S.country !== "all" ? ` · <button class="linkbtn small" data-act="clearFilters">Clear filters</button>` : ""}</div></section>`;
}

function wineCard(w) {
  const t = typeOf(w.type), r = ratingOf(w.id), win = windowOf(w), ph = w.photo_path && S.photos[w.photo_path];
  return `<a class="wcard${w.qty ? "" : " empty"}" href="#/wine/${w.id}">
    <div class="thumb" style="${ph ? `background-image:url('${esc(ph)}')` : ""}">${ph ? "" : ICON.bottle}</div>
    <div><h3 class="serif">${esc(titleOf(w))}</h3>
      <div class="sub">${esc([w.vintage || "NV", whereOf(w)].filter(Boolean).join(" · "))}</div>
      <div class="meta"><span><span class="dot" style="background:${t.color}"></span>${t.name}</span>${isSaved(w) ? `<span class="badge save" title="Saved for ${esc(w.save_for)}">Saved: ${esc(w.save_for)}</span>` : ""}${Number(w.bottle_ml || 750) !== 750 ? `<span class="badge">${sizeShort(Number(w.bottle_ml))}</span>` : ""}${r ? stars(r) : ""}${win ? `<span class="win ${win.cls}">${win.text}</span>` : ""}${w.price != null ? `<span class="muted">${money(conv(w.price, w.currency), S.cur)}</span>` : w.est_price != null ? `<span class="muted" style="font-style:italic">${estText(w)}</span>` : ""}</div></div>
    <div class="qty"><b>${w.qty}</b><span>${w.qty === 1 ? "bottle" : "bottles"}</span></div></a>`;
}

function viewCellar() {
  const st = stats();
  const q = norm(S.q);
  let list = S.wines.filter(w => (S.showEmpty || w.qty > 0) &&
    (S.country === "all" || (w.country || "Unknown") === S.country) &&
    (S.type === "all" || (S.type === "ready" ? (windowOf(w)?.rank ?? 9) <= 2 : w.type === S.type)) &&
    (!q || norm([w.producer, w.name, w.vintage, w.region, w.appellation, w.country, w.grapes, w.bought_where, w.pairings, w.save_for].join(" ")).includes(q)));
  const by = {
    recent: (a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""),
    name: (a, b) => titleOf(a).localeCompare(titleOf(b)),
    vintage: (a, b) => (a.vintage || 9999) - (b.vintage || 9999),
    price: (a, b) => ((b.price != null ? conv(b.price, b.currency) : estIn(b)) || 0) - ((a.price != null ? conv(a.price, a.currency) : estIn(a)) || 0),
    rating: (a, b) => (ratingOf(b.id) || 0) - (ratingOf(a.id) || 0),
    window: (a, b) => (isSaved(a) ? 10 : windowOf(a)?.rank ?? 9) - (isSaved(b) ? 10 : windowOf(b)?.rank ?? 9) || (a.drink_until || 9999) - (b.drink_until || 9999),
    qty: (a, b) => b.qty - a.qty
  };
  list.sort((a, b) => (by[S.sort] || by.window)(a, b) || titleOf(a).localeCompare(titleOf(b)));
  const byCountry = {}; S.wines.filter(w => S.showEmpty || w.qty > 0).forEach(w => { const c = w.country || "Unknown"; byCountry[c] = (byCountry[c] || 0) + 1; });
  const countries = Object.keys(byCountry).sort((a, b) => byCountry[b] - byCountry[a] || a.localeCompare(b));
  const types = TYPES.filter(t => S.wines.some(w => w.type === t.id && (S.showEmpty || w.qty > 0)));
  const chip = (id, label) => `<button class="chip" data-type="${id}" aria-pressed="${S.type === id}">${label}</button>`;
  return `${header("cellar")}
    <div class="kpis">
      <div class="kpi"><div class="n">${st.bottles}</div><div class="l">bottles</div></div>
      <div class="kpi"><div class="n">${st.wines}</div><div class="l">different wines</div></div>
      <div class="kpi" title="What you paid where you entered a price, otherwise the estimate"><div class="n">${st.total}</div><div class="l">estimated value <span class="curtog">${VIEW_CURS.map(c => `<button data-cur="${c}" aria-pressed="${S.cur === c}">${c === "USD" ? "$" : "€"}</button>`).join("")}</span>${st.unpriced.length ? `<br><span>${st.unpriced.reduce((a, w) => a + w.qty, 0)} without a price</span>` : ""}</div></div>
      <div class="kpi"><div class="n">${st.ready}</div><div class="l">ready to drink${st.soon ? `, <span style="color:var(--warn)">${st.soon} soon</span>` : ""}</div></div>
    </div>
    ${shelfChart()}
    ${S.wines.length ? `<div class="tools"><input class="fi" type="search" placeholder="Search producer, region, grape…" value="${esc(S.q)}" data-f="q">
      <select class="fi" data-f="sort" aria-label="Sort">${[["window", "Drink soonest"], ["recent", "Recently changed"], ["name", "Name"], ["vintage", "Oldest vintage"], ["price", "Price"], ["rating", "Our rating"], ["qty", "Most bottles"]].map(([v, l]) => `<option value="${v}" ${S.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      ${countries.length > 1 ? `<select class="fi" data-f="country" aria-label="Country"><option value="all">All countries</option>${countries.map(c => `<option value="${esc(c)}" ${S.country === c ? "selected" : ""}>${esc(c)} (${byCountry[c]})</option>`).join("")}</select>` : ""}</div>
    <div class="chips">${chip("all", "All")}${chip("ready", "Ready to drink")}${types.map(t => chip(t.id, t.name)).join("")}</div>
    <div class="list">${list.map(wineCard).join("") || `<div class="empty-state">Nothing matches.</div>`}</div>
    ${st.unpriced.length ? `<p style="text-align:center;margin-bottom:0"><button class="linkbtn" data-act="estimateAll" ${S.busy ? "disabled" : ""}>${S.estimating ? esc(S.estimating) : `Estimate prices for ${st.unpriced.length} ${st.unpriced.length === 1 ? "wine" : "wines"} with no price`}</button></p>` : ""}
    ${S.msg ? `<p class="err" style="text-align:center">${esc(S.msg)}</p>` : ""}
    <p style="text-align:center"><button class="linkbtn" data-act="toggleEmpty">${S.showEmpty ? "Hide finished wines" : `Show finished wines (${S.wines.filter(w => !w.qty).length})`}</button></p>`
    : `<div class="panel empty-state"><div style="color:var(--wine)">${ICON.bottle}</div><p><b>Your cellar is empty.</b><br>Add your first bottle by taking a photo of the label.</p></div>`}
    <a class="btn fab" href="#/add">${ICON.camera}Add bottle</a>`;
}

function viewWine(id) {
  const w = S.wines.find(x => x.id === id);
  if (!w) return `${header("cellar")}<a class="back" href="#/">${ICON.back}Cellar</a><div class="empty-state">That wine isn't here anymore.</div>`;
  const t = typeOf(w.type), r = ratingOf(w.id), win = windowOf(w), ph = w.photo_path && S.photos[w.photo_path];
  const evs = S.events.filter(e => e.wine_id === id);
  const fact = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : "";
  const added = S.justAdded === id ? `<div class="note" style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:14px">
      <span><b>Added to the cellar.</b> Got more to add?</span>
      <span style="display:flex;gap:8px;flex-wrap:wrap"><label class="btn" style="cursor:pointer">${ICON.camera}Add another bottle<input type="file" accept="image/*" capture="environment" data-label hidden></label>
      <a class="btn ghost" href="#/add" data-act="byhandNext">By hand</a></span></div>` : "";
  return `${header("cellar")}<a class="back" href="#/">${ICON.back}Cellar</a>${added}
    <div class="detail">
      <div><div class="photo" style="${ph ? `background-image:url('${esc(ph)}')` : ""}">${ph ? "" : ICON.bottle}</div>
        <label class="btn ghost block" style="margin-top:8px;cursor:pointer">${ICON.camera}${ph ? "Change photo" : "Add photo"}<input type="file" accept="image/*" capture="environment" data-photo="${w.id}" hidden></label></div>
      <div>
        <div class="muted small"><span class="dot" style="background:${t.color}"></span>${t.name}${w.vintage ? ` · ${w.vintage}` : " · NV"}</div>
        <h1 class="serif">${esc(titleOf(w))}</h1>
        <div class="muted">${esc(whereOf(w))}</div>
        <div class="bigqty"><b>${w.qty}</b><span class="muted">${w.qty === 1 ? "bottle" : "bottles"} on the shelf</span></div>
        <div class="actions">
          <button class="btn" data-act="open" ${w.qty ? "" : "disabled"}>${ICON.glass}Open a bottle</button>
          <button class="btn soft" data-act="more">+ Add bottles</button>
          <button class="btn ghost" data-act="remove" ${w.qty ? "" : "disabled"}>Remove</button>
        </div>
        <dl class="facts">
          ${fact("Our rating", r ? `${stars(r)} <span class="muted small">${r.toFixed(1)} from ${evs.filter(e => e.kind === "opened" && e.rating).length}</span>` : "")}
          ${fact("Official score", esc(w.official_score))}
          ${fact("When to drink", win ? `<span class="win ${win.cls}">${win.text}</span>${timeline(w)}` : "")}
          ${fact("Saved for", isSaved(w) ? `<span class="badge save">${esc(w.save_for)}</span>` : "")}
          ${fact("Pairs with", w.pairings ? esc(w.pairings) : "")}
          ${fact("Style", w.body || w.sweetness || w.tannin ? `<div class="style">${["body", "sweetness", "tannin"].filter(k => w[k]).map(k => `<div class="srow"><span class="muted">${STYLE[k].label}</span><span class="dots" aria-hidden="true">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= w[k] ? "on" : ""}"></i>`).join("")}</span><span>${STYLE[k].words[w[k] - 1]}</span></div>`).join("")}</div>` : "")}
          ${!w.pairings && !w.body ? fact("Pairing & style", `<button class="linkbtn" data-act="profile" ${S.busy ? "disabled" : ""}>Suggest pairing and style</button>`) : ""}
          ${fact("Bottle size", Number(w.bottle_ml || 750) !== 750 ? sizeShort(Number(w.bottle_ml)) + ` <span class="muted small">(${w.bottle_ml} ml)</span>` : "")}
          ${fact("Grapes", esc(w.grapes))}
          ${fact("Region", esc([w.appellation, w.region, w.country].filter(Boolean).join(", ")))}
          ${fact("Price paid", w.price != null ? `${money(w.price, w.currency)}${w.currency !== S.cur ? ` <span class="muted">(≈ ${money(conv(w.price, w.currency), S.cur)})</span>` : ""} <span class="muted small">per bottle${evs.filter(e => e.kind === "added" && e.price != null).length > 1 ? ", average" : ""}</span>` : `<span class="muted">Not entered</span> <button class="linkbtn small" data-act="edit">Add</button>`)}
          ${fact("Estimated value", w.est_price != null ? `~${money(Math.round(estIn(w)), S.cur)}${(w.est_currency || "USD") !== S.cur ? ` <span class="muted">(${money(w.est_price, w.est_currency || "USD")})</span>` : ""} <span class="muted small">per bottle, typical ${w.est_currency === "EUR" ? "Dutch" : "US"} store price</span> <button class="linkbtn small" data-act="estimate" ${S.busy ? "disabled" : ""}>Redo</button>${valueDiff(w)}` : `<button class="linkbtn" data-act="estimate" ${S.busy ? "disabled" : ""}>Estimate value</button>`)}
          ${fact("Bought at", esc(w.bought_where))}
          ${fact("Location", esc(w.location))}
          ${fact("Notes", esc(w.notes).replace(/\n/g, "<br>"))}
        </dl>
        ${S.msg && !S.modal ? `<p class="err">${esc(S.msg)}</p>` : ""}
        <div class="actions"><button class="btn ghost" data-act="edit">Edit details</button><button class="btn danger" data-act="delete">Delete wine</button></div>
      </div>
    </div>
    <section class="panel" style="margin-top:18px"><h2 class="serif" style="margin:0 0 6px;font-size:20px">History</h2>
      ${evs.length ? `<ul class="events">${evs.map(e => eventRow(e, false)).join("")}</ul>` : `<p class="muted">Nothing yet.</p>`}</section>`;
}

function eventRow(e, showWine) {
  const w = S.wines.find(x => x.id === e.wine_id);
  const ico = { added: "+", opened: "🍷", removed: "−" }[e.kind];
  const what = e.kind === "added" ? `Added ${e.qty} ${e.qty === 1 ? "bottle" : "bottles"}${e.price != null ? ` at ${money(e.price, w?.currency)}` : ""}`
    : e.kind === "opened" ? `Opened ${e.qty > 1 ? e.qty + " bottles" : "a bottle"}` : `Removed ${e.qty} ${e.qty === 1 ? "bottle" : "bottles"}`;
  return `<li><span class="ev-ico ${e.kind}">${ico}</span>
    <div>${showWine && w ? `<a href="#/wine/${w.id}" style="font-weight:700;text-decoration:none">${esc(titleOf(w))}${w.vintage ? " " + w.vintage : ""}</a><br>` : ""}
      <span>${what}</span> ${e.rating ? stars(e.rating) : ""}
      <div class="muted small">${fmtDate(e.happened_on)} · ${esc(memberName(e.user_id))}${e.occasion ? ` · ${esc(e.occasion)}` : ""}</div>
      ${e.note ? `<div class="small" style="margin-top:2px">${esc(e.note)}</div>` : ""}
      ${e.kind === "opened" ? `<button class="linkbtn small" data-act="editEvent" data-id="${e.id}">${e.rating || e.note ? "Edit rating" : "Add rating"}</button>` : ""}</div>
    <button class="xbtn" data-act="undo" data-id="${e.id}" title="Undo" aria-label="Undo">×</button></li>`;
}

function viewHistory() {
  const opened = S.events.filter(e => e.kind === "opened");
  const thisYear = opened.filter(e => e.happened_on.startsWith(String(YEAR))).reduce((a, e) => a + e.qty, 0);
  const rated = opened.filter(e => e.rating);
  const avg = rated.length ? (rated.reduce((a, e) => a + e.rating, 0) / rated.length).toFixed(1) : "–";
  const added = S.events.filter(e => e.kind === "added" && e.happened_on.startsWith(String(YEAR))).reduce((a, e) => a + e.qty, 0);
  return `${header("history")}
    <div class="kpis">
      <div class="kpi"><div class="n">${thisYear}</div><div class="l">opened in ${YEAR}</div></div>
      <div class="kpi"><div class="n">${added}</div><div class="l">added in ${YEAR}</div></div>
      <div class="kpi"><div class="n">${opened.reduce((a, e) => a + e.qty, 0)}</div><div class="l">opened all time</div></div>
      <div class="kpi"><div class="n">${avg}</div><div class="l">average rating</div></div>
    </div>
    <section class="panel">${S.events.length ? `<ul class="events">${S.events.map(e => eventRow(e, true)).join("")}</ul>` : `<p class="muted">Nothing yet. Add a bottle to get started.</p>`}</section>`;
}

function viewSettings() {
  const link = `${location.origin}${location.pathname}#/join/${S.cellar.invite_code}`;
  return `${header("settings")}
    <section class="panel"><h2 class="serif" style="margin-top:0">Invite</h2>
      <p class="muted">Send this link to someone you want to share the cellar with. They sign in with Google and see the same bottles.</p>
      <div class="code" style="margin:6px 0 12px">${esc(S.cellar.invite_code)}</div>
      <div class="actions"><button class="btn" data-act="share" data-link="${esc(link)}">Share invite link</button></div>
      ${S.msg ? `<p class="muted small">${esc(S.msg)}</p>` : ""}</section>
    <section class="panel" style="margin-top:14px"><h2 class="serif" style="margin-top:0">Members</h2>
      ${S.members.map(m => `<div style="padding:4px 0">${esc(m.name || "Member")}${m.user_id === S.user.id ? ' <span class="muted small">(you)</span>' : ""}</div>`).join("")}</section>
    <section class="panel" style="margin-top:14px"><h2 class="serif" style="margin-top:0">Cellar</h2>
      <p class="muted small" style="margin-top:0">Signed in as ${esc(S.user.email || myName() || "")}.</p>
      <button class="btn ghost" data-act="signout">Sign out</button></section>`;
}

/* add flow: photo -> reading -> form (or straight to form by hand) */
function wineForm(d, opts = {}) {
  const v = k => esc(d[k] ?? "");
  const inp = (k, label, attrs = "", cls = "") => `<label class="${cls}">${label}<input class="fi" name="${k}" value="${v(k)}" ${attrs}></label>`;
  return `<form class="form" data-form="${opts.form}">
    ${inp("producer", "Producer", 'maxlength="120" placeholder="e.g. Ridge"')}
    ${inp("name", "Wine", 'maxlength="160" placeholder="e.g. Monte Bello"')}
    ${inp("vintage", "Vintage", 'inputmode="numeric" maxlength="4" placeholder="NV"')}
    <label>Type<select class="fi" name="type" style="width:100%">${TYPES.map(t => `<option value="${t.id}" ${d.type === t.id ? "selected" : ""}>${t.name}</option>`).join("")}</select></label>
    ${inp("region", "Region", 'maxlength="80" placeholder="e.g. Napa Valley"')}
    ${inp("country", "Country", 'maxlength="60"')}
    ${inp("appellation", "Appellation", 'maxlength="100"')}
    ${inp("grapes", "Grapes", 'maxlength="160"')}
    ${opts.stock ? `${inp("qty", "Bottles", 'inputmode="numeric" required')}
      <label>Price per bottle${d.est_price ? ` <span class="muted" style="font-weight:400">(est. ~${money(d.est_price, d.est_currency || "USD")} if left blank)</span>` : ""}<div style="display:flex;gap:6px"><input class="fi" name="price" value="${v("price")}" inputmode="decimal" placeholder="${d.est_price ? "Leave blank to use estimate" : "0.00"}"><select class="fi" name="currency">${CURRENCIES.map(c => `<option ${d.currency === c ? "selected" : ""}>${c}</option>`).join("")}</select></div></label>
      ${inp("bought_where", "Bought at", 'maxlength="120" placeholder="Store, winery, gift…"')}
      ${inp("date", "Date added", 'type="date"')}`
    : `<label>Price per bottle<div style="display:flex;gap:6px"><input class="fi" name="price" value="${v("price")}" inputmode="decimal"><select class="fi" name="currency">${CURRENCIES.map(c => `<option ${d.currency === c ? "selected" : ""}>${c}</option>`).join("")}</select></div></label>
      ${inp("bought_where", "Bought at", 'maxlength="120"')}`}
    <label>Bottle size<select class="fi" name="bottle_ml" style="width:100%">${SIZES.map(([ml, l]) => `<option value="${ml}" ${(Number(d.bottle_ml) || 750) === ml ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    ${inp("save_for", "Save for", 'maxlength="120" placeholder="Leave blank, or e.g. Anniversary 2028"')}
    ${inp("pairings", "Pairs with", 'maxlength="300" placeholder="e.g. Steak, lamb, aged cheddar"', "full")}
    <div class="full stylepick">${["body", "sweetness", "tannin"].map(k => `<label>${STYLE[k].label}${k === "tannin" ? ' <span class="muted" style="font-weight:400">(reds)</span>' : ""}<select class="fi" name="${k}" style="width:100%"><option value="">–</option>${STYLE[k].words.map((wd, i) => `<option value="${i + 1}" ${Number(d[k]) === i + 1 ? "selected" : ""}>${wd}</option>`).join("")}</select></label>`).join("")}</div>
    ${inp("official_score", "Official score", 'maxlength="80" placeholder="e.g. WS 93, Vivino 4.2"')}
    <label>Best years<div style="display:flex;gap:6px;align-items:center"><input class="fi" name="peak_from" value="${v("peak_from")}" inputmode="numeric" maxlength="4" placeholder="From"><span class="muted">to</span><input class="fi" name="peak_until" value="${v("peak_until")}" inputmode="numeric" maxlength="4" placeholder="Until"></div></label>
    <label>Drinking window<div style="display:flex;gap:6px;align-items:center"><input class="fi" name="drink_from" value="${v("drink_from")}" inputmode="numeric" maxlength="4" placeholder="From"><span class="muted">to</span><input class="fi" name="drink_until" value="${v("drink_until")}" inputmode="numeric" maxlength="4" placeholder="Until"></div></label>
    <label class="full">Notes<textarea class="fi" name="notes" rows="2" maxlength="2000">${v("notes")}</textarea></label>
    <div class="full" style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
      <a class="btn ghost" href="${opts.cancel}">Cancel</a><button class="btn" ${S.busy ? "disabled" : ""}>${S.busy ? "Saving…" : opts.submit}</button></div>
    ${S.msg ? `<p class="err full">${esc(S.msg)}</p>` : ""}
  </form>`;
}

function viewAdd() {
  const a = S.add || (S.add = { stage: "start" });
  let body;
  if (a.stage === "start") {
    body = `<div class="panel" style="text-align:center;padding:30px 18px">
      <p style="margin-top:0">Take a photo of the front label. We'll fill in the details.</p>
      <label class="btn" style="cursor:pointer;padding:16px 24px">${ICON.camera}Take or choose a photo<input type="file" accept="image/*" capture="environment" data-label hidden></label>
      <p><button class="linkbtn" data-act="byhand">Or enter it by hand</button></p>
      ${S.msg ? `<p class="err">${esc(S.msg)}</p>` : ""}</div>`;
  } else if (a.stage === "reading") {
    body = `<div class="panel" style="text-align:center">${a.preview ? `<img src="${a.preview}" alt="" style="max-height:220px;border-radius:12px">` : ""}<div class="spinner"></div><p class="muted">Reading the label…</p></div>`;
  } else {
    const same = findSame(a.draft);
    body = `${a.preview ? `<img src="${a.preview}" alt="" style="max-height:200px;max-width:100%;border-radius:12px;display:block;margin:0 auto ${a.crop ? 4 : 12}px">` : ""}
      ${a.crop ? `<p style="text-align:center;margin:0 0 12px"><button class="linkbtn small" data-act="cropToggle">${a.blob === a.crop.blob ? "Use the full photo instead" : "Use just the label"}</button></p>` : ""}
      ${a.note ? `<p class="note">${esc(a.note)}</p>` : ""}
      ${same ? `<div class="note" style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:12px">
        <span>You already have <b>${esc(titleOf(same))} ${same.vintage || ""}</b> (${same.qty} on the shelf).</span>
        <a class="btn soft" href="#/wine/${same.id}" data-act="gomore" data-id="${same.id}">Add to that one</a></div>` : ""}
      <div class="panel">${wineForm(a.draft, { form: "add", stock: true, submit: "Add to cellar", cancel: "#/" })}</div>`;
  }
  return `${header("cellar")}<a class="back" href="#/">${ICON.back}Cellar</a><h1 class="serif" style="margin:0 0 12px">Add a bottle</h1>${body}`;
}

function viewEdit(id) {
  const w = S.wines.find(x => x.id === id);
  if (!w) return viewWine(id);
  if (!S.add || S.add.editing !== id) S.add = { editing: id, draft: { ...w } };
  return `${header("cellar")}<a class="back" href="#/wine/${id}">${ICON.back}${esc(titleOf(w))}</a><h1 class="serif" style="margin:0 0 12px">Edit details</h1>
    <div class="panel">${wineForm(S.add.draft, { form: "edit", stock: false, submit: "Save", cancel: `#/wine/${id}` })}</div>`;
}

function modal() {
  const m = S.modal; if (!m) return "";
  const w = S.wines.find(x => x.id === m.wine) || {};
  let inner = "";
  const rate = `<div class="rate" role="radiogroup" aria-label="Rating">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-rate="${n}" class="${(m.rating || 0) >= n ? "on" : ""}" aria-label="${n} star${n > 1 ? "s" : ""}">★</button>`).join("")}</div>`;
  if (m.kind === "open" || m.kind === "editEvent") {
    inner = `<h2 class="serif">${m.kind === "open" ? "Open a bottle" : "Rating"}</h2><p class="muted" style="margin-top:-6px">${esc(titleOf(w))}${w.vintage ? " " + w.vintage : ""}</p>
      ${m.kind === "open" && isSaved(w) ? `<p class="note"><b>Heads up:</b> this one is saved for ${esc(w.save_for)}.${w.qty > 1 ? "" : " It's the last bottle."}</p>` : ""}
      <form class="form" data-form="${m.kind}"><div class="full"><div class="small" style="font-weight:600;margin-bottom:2px">How was it?</div>${rate}<div class="muted small">Optional. You can rate it later too.</div></div>
      <label class="full">Notes<textarea class="fi" name="note" rows="3" maxlength="1000" placeholder="What did you think?">${esc(m.note || "")}</textarea></label>
      <label>Occasion<input class="fi" name="occasion" value="${esc(m.occasion || "")}" maxlength="120" placeholder="Dinner with friends…"></label>
      <label>Date<input class="fi" type="date" name="date" value="${esc(m.date || today())}"></label>
      <div class="full" style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn" ${S.busy ? "disabled" : ""}>${m.kind === "open" ? "Opened" : "Save"}</button></div>
      ${S.msg ? `<p class="err full">${esc(S.msg)}</p>` : ""}</form>`;
  } else if (m.kind === "more") {
    inner = `<h2 class="serif">Add bottles</h2><p class="muted" style="margin-top:-6px">${esc(titleOf(w))}${w.vintage ? " " + w.vintage : ""}</p>
      <form class="form" data-form="more"><label>Bottles<input class="fi" name="qty" value="1" inputmode="numeric" required></label>
      <label>Price per bottle (${esc(w.currency || "USD")})<input class="fi" name="price" value="${w.price ?? ""}" inputmode="decimal"></label>
      <label>Date<input class="fi" type="date" name="date" value="${today()}"></label>
      <label>Note<input class="fi" name="note" maxlength="500" placeholder="Where from, gift…"></label>
      <div class="full" style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn" ${S.busy ? "disabled" : ""}>Add</button></div>
      ${S.msg ? `<p class="err full">${esc(S.msg)}</p>` : ""}</form>`;
  } else if (m.kind === "remove") {
    inner = `<h2 class="serif">Remove bottles</h2><p class="muted" style="margin-top:-6px">For bottles that left without being opened by you: a gift, a broken bottle, a miscount.</p>
      <form class="form" data-form="remove"><label>Bottles<input class="fi" name="qty" value="1" inputmode="numeric" required></label>
      <label>Date<input class="fi" type="date" name="date" value="${today()}"></label>
      <label class="full">Why<input class="fi" name="note" maxlength="500" placeholder="Gave to Mom, broke…"></label>
      <div class="full" style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn" ${S.busy ? "disabled" : ""}>Remove</button></div>
      ${S.msg ? `<p class="err full">${esc(S.msg)}</p>` : ""}</form>`;
  } else if (m.kind === "confirm") {
    inner = `<h2 class="serif">${esc(m.title)}</h2><p>${esc(m.text)}</p>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost" data-act="close">Cancel</button><button class="btn" data-act="confirm">${esc(m.yes)}</button></div>
      ${S.msg ? `<p class="err">${esc(S.msg)}</p>` : ""}`;
  }
  return `<div class="modal-bg" data-act="bg"><div class="modal" role="dialog" aria-modal="true">${inner}</div></div>`;
}

/* ---------- render + routing ---------- */
function route() { return location.hash.replace(/^#\/?/, "").split("/"); }
let lastView = "";
function render() {
  const keepFocus = document.activeElement?.dataset?.f;
  const [r0, r1] = route();
  let html;
  if (!sb) html = `<div class="hero"><p>Can't connect right now. Try again later.</p></div>`;
  else if (S.loading) html = `<div class="spinner" style="margin-top:80px"></div>`;
  else if (!S.user || S.user.is_anonymous) html = viewSignIn();
  else if (r0 === "join" && r1 && !S.cellars.some(c => c.invite_code === r1.toUpperCase())) html = viewSetup(r1);
  else if (!S.cellar) html = viewSetup();
  else if (r0 === "wine" && r1) html = viewWine(r1);
  else if (r0 === "edit" && r1) html = viewEdit(r1);
  else if (r0 === "add") html = viewAdd();
  else if (r0 === "history") html = viewHistory();
  else if (r0 === "settings") html = viewSettings();
  else html = viewCellar();
  app.innerHTML = html + modal();
  const view = r0 + "/" + (r1 || "");
  if (view !== lastView) { lastView = view; if (!S.modal) window.scrollTo(0, 0); }
  if (keepFocus) { const el = app.querySelector(`[data-f="${keepFocus}"]`); if (el) { el.focus(); if (el.setSelectionRange && el.type === "search") el.setSelectionRange(el.value.length, el.value.length); } }
}
window.addEventListener("hashchange", () => {
  const [r0, r1] = route();
  if (r0 !== "add") S.add = r0 === "edit" && S.add?.editing === r1 ? S.add : null;
  S.msg = ""; S.modal = null;
  if (!(r0 === "wine" && r1 === S.justAdded)) S.justAdded = null;
  if (r0 === "join" && r1 && S.cellars.some(c => c.invite_code === r1.toUpperCase())) { location.hash = "#/"; return; }
  render();
});

async function act(fn) {
  S.busy = true; S.msg = ""; render();
  try { await fn(); } catch (e) { console.error(e); S.msg = errMsg(e); }
  S.busy = false; render();
}
const numOrNull = v => { const s = String(v ?? "").replace(",", ".").trim(); if (!s) return null; const n = Number(s); return isFinite(n) ? n : null; };
function formData(f) {
  const d = Object.fromEntries(new FormData(f).entries());
  ["vintage", "drink_from", "drink_until", "peak_from", "peak_until"].forEach(k => { if (k in d) { const n = parseInt(d[k]); d[k] = n >= 1800 && n <= 2200 ? n : null; } });
  return d;
}

app.addEventListener("input", e => {
  const f = e.target.dataset.f;
  if (f === "q") { S.q = e.target.value; render(); }
});
app.addEventListener("change", async e => {
  const t = e.target;
  if (t.dataset.f === "sort") { S.sort = t.value; render(); return; }
  if (t.dataset.f === "country") { S.country = t.value; render(); return; }
  if (t.matches("[data-label]") && t.files[0]) {
    const file = t.files[0];
    S.msg = "";
    try {
      const blob = await photoBlob(file);
      S.add = { stage: "reading", blob, preview: URL.createObjectURL(blob) }; S.justAdded = null;
      if (route()[0] !== "add") location.hash = "#/add"; else render();
      try {
        const r = await readLabel(blob);
        const crop = await cropTo(blob, r.label_box).catch(() => null);
        if (crop) { S.add.full = { blob, preview: S.add.preview }; S.add.crop = { blob: crop, preview: URL.createObjectURL(crop) }; S.add.blob = crop; S.add.preview = S.add.crop.preview; }
        delete r.label_box;
        S.add.draft = { ...r, qty: 1, currency: S.cur, date: today() };
        S.add.note = r.confidence === "low" ? "The label was hard to read. Check the details below." : "";
      } catch (err) {
        S.add.draft = { type: "red", qty: 1, currency: S.cur, date: today() };
        S.add.note = errMsg(err);
      }
      S.add.stage = "form";
    } catch (err) { S.add = { stage: "start" }; S.msg = "Couldn't open that photo."; }
    render(); return;
  }
  if (t.matches("[data-photo]") && t.files[0]) {
    const id = t.dataset.photo, file = t.files[0];
    await act(async () => {
      const w = S.wines.find(x => x.id === id);
      const full = await photoBlob(file);
      let blob = full;
      try { const r = await readLabel(full); blob = (await cropTo(full, r.label_box)) || full; } catch (err) { /* keep the full photo */ }
      const path = await uploadPhoto(blob);
      await rpc("update_wine", { p_wine: id, p_data: { photo_path: path } });
      if (w?.photo_path) sb.storage.from("wine-photos").remove([w.photo_path]);
      await loadCellar();
    });
  }
});

app.addEventListener("click", async e => {
  const chartBtn = e.target.closest("[data-chart]");
  if (chartBtn) { S.chart = chartBtn.dataset.chart; render(); return; }
  const ctry = e.target.closest("[data-country]");
  if (ctry) { S.country = S.country === ctry.dataset.country ? "all" : ctry.dataset.country; render(); return; }
  const curBtn = e.target.closest("[data-cur]");
  if (curBtn) { S.cur = curBtn.dataset.cur; try { localStorage.setItem("wine.cur", S.cur); } catch (err) {} render(); return; }
  const typeChip = e.target.closest("[data-type]");
  if (typeChip) { S.type = typeChip.matches(".chip") || S.type !== typeChip.dataset.type ? typeChip.dataset.type : "all"; render(); return; }
  const rateBtn = e.target.closest("[data-rate]");
  if (rateBtn && S.modal) {
    const form = rateBtn.closest("form"); if (form) { S.modal.note = form.note.value; S.modal.occasion = form.occasion.value; S.modal.date = form.date.value; }
    const n = Number(rateBtn.dataset.rate); S.modal.rating = S.modal.rating === n ? null : n; render(); return;
  }
  const b = e.target.closest("[data-act]"); if (!b) return;
  const a = b.dataset.act;
  if (a === "bg") { if (e.target === b) { S.modal = null; S.msg = ""; render(); } return; }
  const wineId = route()[0] === "wine" ? route()[1] : null;
  if (a === "google") {
    try { localStorage.setItem("wine.oauth", String(Date.now())); localStorage.setItem("wine.after", location.hash); } catch (err) {}
    const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname } });
    if (error) { S.msg = error.message; render(); }
  }
  else if (a === "signout") { await sb.auth.signOut(); location.hash = "#/"; }
  else if (a === "byhandNext") { e.preventDefault(); S.justAdded = null; S.add = { stage: "form", draft: { type: "red", qty: 1, currency: S.cur, date: today() } }; location.hash = "#/add"; }
  else if (a === "byhand") { S.add = { stage: "form", draft: { type: "red", qty: 1, currency: S.cur, date: today() } }; render(); }
  else if (a === "gomore") { e.preventDefault(); S.add = null; location.hash = "#/wine/" + b.dataset.id; setTimeout(() => { S.modal = { kind: "more", wine: b.dataset.id }; render(); }, 0); }
  else if (a === "cropToggle" && S.add?.crop) {
    const f = app.querySelector('form[data-form="add"]'); if (f) S.add.draft = { ...S.add.draft, ...formData(f) };
    const use = S.add.blob === S.add.crop.blob ? S.add.full : S.add.crop;
    S.add.blob = use.blob; S.add.preview = use.preview; render();
  }
  else if (a === "estimate" && wineId) {
    const w = S.wines.find(x => x.id === wineId);
    await act(async () => { const est = await estimatePrice(w); if (est == null) throw { code: "no_estimate" }; await rpc("update_wine", { p_wine: w.id, p_data: est }); await loadCellar(); });
  }
  else if (a === "profile" && wineId) {
    const w = S.wines.find(x => x.id === wineId);
    await act(async () => {
      const wine = { producer: w.producer, name: w.name, vintage: w.vintage, appellation: w.appellation, region: w.region, country: w.country, type: w.type };
      const { data, error } = await sb.functions.invoke("read-wine", { body: { mode: "profile", wine } });
      if (error) { let code = "upstream"; try { code = (await error.context.json()).error || code; } catch (e) {} throw { code }; }
      if (!data || (!data.pairings && !data.body)) throw { code: "no_profile" };
      await rpc("update_wine", { p_wine: w.id, p_data: data }); await loadCellar();
    });
  }
  else if (a === "estimateAll") {
    const todo = stats().unpriced; let done = 0, failed = 0;
    await act(async () => {
      for (const w of todo) {
        S.estimating = `Estimating ${done + failed + 1} of ${todo.length}…`; render();
        try { const est = await estimatePrice(w); if (est != null) { await rpc("update_wine", { p_wine: w.id, p_data: est }); done++; } else failed++; }
        catch (err) { if (/limit|rate_limited/.test(err?.code || "")) { S.estimating = null; throw err; } failed++; }
      }
      S.estimating = null; await loadCellar();
      if (failed) S.msg = `${failed} couldn't be estimated.`;
    });
  }
  else if (a === "clearFilters") { S.type = "all"; S.country = "all"; render(); }
  else if (a === "toggleEmpty") { S.showEmpty = !S.showEmpty; render(); }
  else if (a === "close") { S.modal = null; S.msg = ""; render(); }
  else if (a === "open") { S.modal = { kind: "open", wine: wineId, rating: null, date: today() }; render(); }
  else if (a === "more") { S.modal = { kind: "more", wine: wineId }; render(); }
  else if (a === "remove") { S.modal = { kind: "remove", wine: wineId }; render(); }
  else if (a === "edit") { location.hash = "#/edit/" + wineId; }
  else if (a === "editEvent") {
    const ev = S.events.find(x => String(x.id) === b.dataset.id);
    if (ev) { S.modal = { kind: "editEvent", wine: ev.wine_id, event: ev.id, rating: ev.rating, note: ev.note, occasion: ev.occasion, date: ev.happened_on }; render(); }
  }
  else if (a === "undo") {
    const ev = S.events.find(x => String(x.id) === b.dataset.id); if (!ev) return;
    const label = ev.kind === "added" ? `remove the ${ev.qty} added ${ev.qty === 1 ? "bottle" : "bottles"} from the count` : `put ${ev.qty === 1 ? "the bottle" : ev.qty + " bottles"} back on the shelf`;
    S.modal = { kind: "confirm", title: "Undo this?", text: `This deletes the entry and will ${label}.`, yes: "Undo", run: async () => { await rpc("undo_wine_event", { p_event: ev.id }); } };
    render();
  }
  else if (a === "delete") {
    const w = S.wines.find(x => x.id === wineId); if (!w) return;
    S.modal = { kind: "confirm", title: "Delete this wine?", text: `${titleOf(w)} and its whole history will be deleted for everyone in the cellar. This can't be undone.`, yes: "Delete",
      run: async () => { await rpc("delete_wine", { p_wine: w.id }); if (w.photo_path) sb.storage.from("wine-photos").remove([w.photo_path]); location.hash = "#/"; } };
    render();
  }
  else if (a === "confirm") {
    const run = S.modal?.run; if (!run) return;
    await act(async () => { await run(); S.modal = null; await loadCellar(); });
  }
  else if (a === "share") {
    const link = b.dataset.link;
    if (navigator.share) { try { await navigator.share({ title: "Join our wine cellar", text: "Join our wine cellar:", url: link }); return; } catch (err) { if (err?.name === "AbortError") return; } }
    try { await navigator.clipboard.writeText(link); S.msg = "Link copied."; } catch (err) { S.msg = link; }
    render();
  }
});

app.addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form, d = formData(f);
  if (kind === "create") await act(async () => {
    const id = await rpc("create_wine_cellar", { p_name: d.name, p_member: myName() });
    try { localStorage.setItem("wine.cellar", id); } catch (err) {}
    await loadAll();
  });
  else if (kind === "join") await act(async () => {
    const id = await rpc("join_wine_cellar", { p_code: d.code, p_member: myName() });
    try { localStorage.setItem("wine.cellar", id); } catch (err) {}
    location.hash = "#/"; await loadAll();
  });
  else if (kind === "add") {
    S.add.draft = { ...S.add.draft, ...d };
    const qty = parseInt(d.qty);
    if (!(qty >= 1)) { S.msg = ERR.bad_qty; render(); return; }
    if (!d.producer && !d.name) { S.msg = "Add at least a producer or a wine name."; render(); return; }
    await act(async () => {
      const photo = S.add.blob ? await uploadPhoto(S.add.blob) : null;
      const { qty: _q, price, date, ...wine } = d;
      const id = await rpc("add_wine", { p_cellar: S.cellar.id, p_wine: { ...wine, photo_path: photo, est_price: S.add.draft.est_price ?? null, est_currency: S.add.draft.est_currency || "USD" }, p_qty: qty, p_price: numOrNull(price), p_date: date || null, p_note: null });
      S.add = null; S.justAdded = id; await loadCellar(); location.hash = "#/wine/" + id;
    });
  }
  else if (kind === "edit") {
    const id = S.add.editing; S.add.draft = { ...S.add.draft, ...d };
    await act(async () => {
      await rpc("update_wine", { p_wine: id, p_data: { ...d, price: numOrNull(d.price) } });
      S.add = null; await loadCellar(); location.hash = "#/wine/" + id;
    });
  }
  else if (kind === "open" || kind === "editEvent") {
    const m = S.modal;
    await act(async () => {
      if (kind === "open") await rpc("take_bottle", { p_wine: m.wine, p_kind: "opened", p_qty: 1, p_rating: m.rating || null, p_note: d.note || null, p_occasion: d.occasion || null, p_date: d.date || null });
      else await rpc("update_wine_event", { p_event: m.event, p_rating: m.rating || null, p_note: d.note || null, p_occasion: d.occasion || null, p_date: d.date || null });
      S.modal = null; await loadCellar();
    });
  }
  else if (kind === "more") {
    const m = S.modal;
    await act(async () => { await rpc("add_bottles", { p_wine: m.wine, p_qty: parseInt(d.qty), p_price: numOrNull(d.price), p_date: d.date || null, p_note: d.note || null }); S.modal = null; await loadCellar(); });
  }
  else if (kind === "remove") {
    const m = S.modal;
    await act(async () => { await rpc("take_bottle", { p_wine: m.wine, p_kind: "removed", p_qty: parseInt(d.qty), p_rating: null, p_note: d.note || null, p_occasion: null, p_date: d.date || null }); S.modal = null; await loadCellar(); });
  }
});
document.addEventListener("keydown", e => { if (e.key === "Escape" && S.modal) { S.modal = null; S.msg = ""; render(); } });

/* ---------- start ---------- */
loadRates();
if (sb) {
  try { localStorage.removeItem("wine.oauth"); } catch (e) {}
  let started = false;
  sb.auth.onAuthStateChange((event, session) => {
    const u = session?.user || null;
    const changed = (u?.id || null) !== (S.user?.id || null);
    S.user = u;
    if (u && !u.is_anonymous) { try { const after = localStorage.getItem("wine.after"); localStorage.removeItem("wine.after"); if (after && after.length > 2) history.replaceState(null, "", location.pathname + after); } catch (e) {} }
    if (!started || changed) { started = true; S.loading = true; render(); setTimeout(loadAll, 0); }
  });
} else render();
