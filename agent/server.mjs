// Northstar server: serves the web page, a read-only API of deals, and "open a live demo deal",
// and runs the agent loop every few minutes. Binds to 127.0.0.1 (Caddy terminates HTTPS in front).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { load, save } from "./store.mjs";
import { tick, evidenceBytes, supplierEvidenceBytes } from "./run.mjs";
import crypto from "node:crypto";
import { keypair, openDeal, readDeal, explorer } from "./chain.mjs";
import { findPort } from "./verify.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const WEB = path.join(ROOT, "web");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "data/chain.json"), "utf8"));
const PORT = Number(process.env.PORT || 8090);
const QUAY_LOCAL = process.env.QUAY_LOCAL || "http://127.0.0.1:8080";
const TICK_MIN = Number(process.env.TICK_MINUTES || 15);
const MAX_OPEN = Number(process.env.MAX_OPEN_DEALS || 4);
const DEMO_GAP_MIN = Number(process.env.DEMO_GAP_MINUTES || 10);
const SUPPLIERS = JSON.parse(fs.readFileSync(path.join(ROOT, "agent/suppliers.json"), "utf8"));
const DEMO_PORTS = ["Los Angeles", "Rotterdam", "Antwerp", "Singapore", "Hamburg", "Felixstowe", "Busan", "Algeciras"];
const TYPES = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", svg: "image/svg+xml", json: "application/json", png: "image/png", webp: "image/webp", ico: "image/x-icon" };

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": type === "application/json" ? "no-store" : "public, max-age=300" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

// What the page needs: no keys, no raw Telegraph payment headers.
function publicDeal(d) {
  return { id: d.id, address: d.address, status: d.status, state: d.state, vessel: d.vessel, mmsi: d.mmsi || null, port: d.port, supplier: d.supplier, supplierCountry: d.supplierCountry,
    commodity: d.commodity, amount: d.amount, createdAt: d.createdAt, deadline: d.deadline, openTx: d.openTx, explorer: explorer(""), dealUrl: `https://explorer.solana.com/address/${d.address}?cluster=devnet`, releaseTx: d.releaseTx, releasedAt: d.releasedAt,
    origin: d.origin, demo: !!d.demo, custom: !!d.custom, portInfo: (({ code, names, lat, lon, radiusKm, zones }) => ({ code, name: names[0], lat, lon, radiusKm, zones }))(findPort(d.port) || { names: [d.port] }), refundTx: d.refundTx, events: d.events,
    supplierCheck: d.supplierCheck && { at: d.supplierCheck.at, verdict: d.supplierCheck.verdict,
      registry: pick(d.supplierCheck.registry), sanctions: pick(d.supplierCheck.sanctions),
      ofac: d.supplierCheck.ofac && { matched: d.supplierCheck.ofac.matched, listDate: d.supplierCheck.ofac.listDate, matches: d.supplierCheck.ofac.matches },
      ofacVessel: d.supplierCheck.ofacVessel && { matched: d.supplierCheck.ofacVessel.matched, mmsi: d.supplierCheck.ofacVessel.mmsi, match: d.supplierCheck.ofacVessel.match } },
    rounds: (d.rounds || []).map((r) => ({ at: r.at, verdict: r.verdict, evidence: r.evidence, tx: r.tx?.signature ? { signature: r.tx.signature, url: explorer(r.tx.signature) } : r.tx?.error ? { error: r.tx.error } : null,
      vessel: pick(r.vessel), port: pick(r.port), second: pick(r.second), corroboration: r.corroboration || null })) };
}
const pick = (a) => a && { ok: a.ok, via: a.via || "x402", miner: a.miner, minerId: a.minerId, result: a.result, receipt: a.receipt, epoch: a.epoch, priceUsdc: a.priceUsdc, ms: a.ms, error: a.error };

async function quayJson(p) { const r = await fetch(QUAY_LOCAL + p, { signal: AbortSignal.timeout(10000) }); return r.json(); }

async function openDemo(body) {
  const db = load();
  const open = db.deals.filter((d) => d.status === "open");
  if (open.length >= MAX_OPEN) return [429, { error: `${open.length} deals are already open. Watch one settle, or try again later.` }];
  const last = Math.max(0, ...db.deals.filter((d) => d.demo).map((d) => Date.parse(d.createdAt)));
  if (Date.now() - last < DEMO_GAP_MIN * 60000) return [429, { error: `A demo deal opened ${Math.round((Date.now() - last) / 60000)} min ago. One every ${DEMO_GAP_MIN} min keeps the test wallet alive.` }];
  const ports = body.port ? [body.port] : [...DEMO_PORTS].sort(() => Math.random() - 0.5);
  let pick = null;
  for (const port of ports) {
    const a = await quayJson(`/approaching?port=${encodeURIComponent(port)}&limit=5`).catch(() => null);
    const s = a?.inbound?.find((x) => x.hours_to_port_area <= 3 && !open.some((d) => d.vessel === x.name));
    if (s) { pick = { port: a.port, ship: s }; break; }
  }
  if (!pick) return [503, { error: "No cargo ship is inbound to a covered port right now. Try again in a few minutes." }];
  const sup = SUPPLIERS[Math.floor(Math.random() * SUPPLIERS.length)];
  const amount = sup.amount;
  const dealId = Date.now();
  const deadline = Math.floor(Date.now() / 1000) + 2 * 86400;
  const r = await openDeal({ buyer: keypair("buyer"), seller: CFG.seller, verifier: CFG.verifier, mint: CFG.mint, dealId, amount: amount * 1e6, vessel: pick.ship.name, port: pick.port, deadline });
  const deal = { id: String(dealId), address: r.deal, mint: CFG.mint, buyer: CFG.buyer, seller: CFG.seller, status: "open", state: "FUNDED", vessel: pick.ship.name, mmsi: pick.ship.mmsi,
    port: pick.port, supplier: sup.name, supplierCountry: sup.country, commodity: sup.commodity, amount, createdAt: new Date().toISOString(), deadline: new Date(deadline * 1000).toISOString(),
    openTx: { signature: r.signature, url: r.url }, origin: { distanceKm: pick.ship.distance_km, hoursToPort: pick.ship.hours_to_port_area, destinationReported: pick.ship.destination }, demo: true, rounds: [] };
  db.deals.unshift(deal); save(db);
  setTimeout(() => runTick(), 2000); // first checks right away
  return [200, publicDeal(deal)];
}

// ---------- "Create your own deal": a visitor picks the port, the ship and the supplier ----------
const USER_GAP_MIN = Number(process.env.USER_GAP_MINUTES || 3);
let portsCache = { at: 0, list: [] };
// Ports where Quay hears cargo ships right now (only those can be watched honestly).
async function coveredPorts() {
  if (Date.now() - portsCache.at < 10 * 60000 && portsCache.list.length) return portsCache.list;
  const all = await quayJson("/ports").catch(() => []);
  const out = [];
  await Promise.all(all.map(async (p) => {
    const a = await quayJson(`/approaching?port=${encodeURIComponent(p.unlocode)}&limit=8`).catch(() => null);
    const n = (a?.inbound || []).filter((x) => x.mmsi && x.name).length;
    if (n) out.push({ code: p.unlocode, name: p.port, inbound: n });
  }));
  out.sort((a, b) => a.name.localeCompare(b.name));
  portsCache = { at: Date.now(), list: out };
  return out;
}
async function inbound(port) {
  const a = await quayJson(`/approaching?port=${encodeURIComponent(port)}&limit=8`).catch(() => null);
  return { port: a?.port || port, ships: (a?.inbound || []).filter((x) => x.mmsi && x.name)
    .map((x) => ({ name: x.name, mmsi: String(x.mmsi), distanceKm: x.distance_km, hoursToPort: x.hours_to_port_area, destination: x.destination || null })) };
}
const clean = (v, max) => String(v ?? "").replace(/[^\p{L}\p{N} .,&'()\-\/]/gu, "").replace(/\s+/g, " ").trim().slice(0, max);

async function openUserDeal(body) {
  const db = load();
  const open = db.deals.filter((d) => d.status === "open");
  if (open.length >= MAX_OPEN + 2) return [429, { error: `${open.length} deals are already open on the shared test wallet. Watch one settle, or try again later.` }];
  const last = Math.max(0, ...db.deals.filter((d) => d.custom).map((d) => Date.parse(d.createdAt)));
  if (Date.now() - last < USER_GAP_MIN * 60000) return [429, { error: `Someone opened a deal ${Math.max(1, Math.round((Date.now() - last) / 60000))} min ago. One every ${USER_GAP_MIN} min keeps the shared test wallet alive.` }];
  const supplier = clean(body.supplier, 80), country = clean(body.country, 40), commodity = clean(body.commodity, 60) || "General cargo";
  const amount = Math.round(Number(body.amount));
  if (supplier.length < 2) return [400, { error: "Enter the supplier's company name." }];
  if (!(amount >= 100 && amount <= 10000)) return [400, { error: "Amount must be between 100 and 10,000 test USDC." }];
  if (!findPort(body.port)) return [400, { error: "Pick a port from the list." }];
  // The ship must really be heading to that port right now, per Quay.
  const live = await inbound(body.port);
  const ship = live.ships.find((x) => x.mmsi === String(body.mmsi));
  if (!ship) return [400, { error: "That ship is no longer in the inbound list for this port. Pick another one." }];
  if (open.some((d) => d.mmsi === ship.mmsi)) return [409, { error: `${ship.name} already has an open deal. Pick another ship.` }];
  const dealId = Date.now();
  const hours = Number(ship.hoursToPort) || 0;
  const deadline = Math.floor(Date.now() / 1000) + Math.max(2 * 86400, Math.ceil((hours + 24) * 3600));
  const r = await openDeal({ buyer: keypair("buyer"), seller: CFG.seller, verifier: CFG.verifier, mint: CFG.mint, dealId, amount: amount * 1e6, vessel: ship.name, port: live.port, deadline });
  const deal = { id: String(dealId), address: r.deal, mint: CFG.mint, buyer: CFG.buyer, seller: CFG.seller, status: "open", state: "FUNDED", vessel: ship.name, mmsi: ship.mmsi,
    port: live.port, supplier, supplierCountry: country || null, commodity, amount, createdAt: new Date().toISOString(), deadline: new Date(deadline * 1000).toISOString(),
    openTx: { signature: r.signature, url: r.url }, origin: { distanceKm: ship.distanceKm, hoursToPort: ship.hoursToPort, destinationReported: ship.destination }, custom: true, rounds: [] };
  db.deals.unshift(deal); save(db);
  setTimeout(() => runTick(), 2000);
  return [200, publicDeal(deal)];
}

let ticking = false;
async function runTick() {
  if (ticking) return; ticking = true;
  try { await tick((l) => console.log(new Date().toISOString(), l)); } catch (e) { console.error("tick failed", e.message); } finally { ticking = false; }
}

// "Before you order" (#58): each live check buys ~5 Telegraph answers (~$0.05), so it is capped:
// 3 per visitor and 12 in total per hour. Past that, the page shows the saved live runs instead.
import { beforeYouOrder } from "./landed.mjs";
import { sellAbroad } from "./listing.mjs";
const byoHits = new Map(); let byoHour = [];
function byoAllowed(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",")[0].trim(), now = Date.now();
  byoHour = byoHour.filter((t) => now - t < 3600e3);
  const mine = (byoHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (mine.length >= 3 || byoHour.length >= 12) return false;
  mine.push(now); byoHits.set(ip, mine); byoHour.push(now); return true;
}
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (u.pathname === "/api/state") {
      const db = load();
      return send(res, 200, { chain: { ...CFG, cluster: "devnet" }, tickMinutes: TICK_MIN, deals: db.deals.slice(0, 30).map(publicDeal) });
    }
    if (u.pathname === "/api/ports") return send(res, 200, { ports: await coveredPorts() });
    if (u.pathname === "/api/inbound") return send(res, 200, await inbound(String(u.searchParams.get("port") || "").slice(0, 40)));
    if (u.pathname === "/api/deal" && req.method === "POST") {
      let raw = ""; for await (const c of req) { raw += c; if (raw.length > 2000) break; }
      let body = {}; try { body = JSON.parse(raw || "{}"); } catch {}
      try { const [c, b] = await openUserDeal(body); return send(res, c, b); } catch (e) { return send(res, 500, { error: "Could not open the escrow: " + e.message }); }
    }
    if (u.pathname === "/api/before-you-order/examples") { try { const docs = path.join(path.dirname(WEB), "docs"); const f = fs.existsSync(path.join(docs, "qwen-check.json")) ? "qwen-check.json" : "before-you-order.json"; return send(res, 200, JSON.parse(fs.readFileSync(path.join(docs, f), "utf8"))); } catch { return send(res, 404, { error: "no saved runs" }); } }
    if (u.pathname === "/api/before-you-order" && req.method === "POST") {
      let raw = ""; for await (const c of req) { raw += c; if (raw.length > 3000) break; }
      let b = {}; try { b = JSON.parse(raw || "{}"); } catch {}
      if (!byoAllowed(req)) return send(res, 429, { error: "Live checks are capped (each one buys real Telegraph answers). Showing the saved live runs below instead." });
      const input = { quantity: num(b.quantity, 1, 1e7), unitPrice: num(b.unitPrice, 0.0001, 1e7), quoteCurrency: String(b.quoteCurrency || "USD").slice(0, 3).toUpperCase(),
        buyerCurrency: String(b.buyerCurrency || "USD").slice(0, 3).toUpperCase(), freight: num(b.freight, 0, 1e8) || 0, assumedRate: num(b.assumedRate, 0, 1e6),
        salePrice: num(b.salePrice, 0, 1e8), targetMargin: num(b.targetMargin, 0, 1), hs: String(b.hs || "").slice(0, 14), originCountry: String(b.originCountry || "").slice(0, 40),
        supplier: String(b.supplier || "").slice(0, 80) || null, supplierCountry: String(b.supplierCountry || b.originCountry || "").slice(0, 40), destination: String(b.destination || "").slice(0, 40) };
      if (!input.quantity || !input.unitPrice || !input.destination) return send(res, 400, { error: "Quantity, unit price and destination port are required." });
      try { return send(res, 200, await beforeYouOrder(input)); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u.pathname.startsWith("/api/evidence/")) {
      // The exact bytes behind an on-chain evidence hash: sha256(bytes) must equal the hash in the deal account.
      const h = u.pathname.slice("/api/evidence/".length).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(h)) return send(res, 400, { error: "Give the 64-hex-character evidence hash." });
      const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
      for (const d of load().deals) {
        const cands = [...(d.rounds || []).map((r) => ({ at: r.at, kind: "round", tx: r.tx?.signature || null, bytes: evidenceBytes(r) })),
          ...(d.supplierCheck ? [{ at: d.supplierCheck.at, kind: "supplier_blocked", tx: (d.events || []).find((e) => e.kind === "blocked")?.tx?.signature || null, bytes: supplierEvidenceBytes(d.supplierCheck.verdict) }] : [])];
        const hit = cands.find((c) => sha(c.bytes) === h);
        if (hit) {
          if (u.searchParams.get("raw") === "1") { res.writeHead(200, { "Content-Type": "application/octet-stream", "Access-Control-Allow-Origin": "*" }); return res.end(hit.bytes); }
          return send(res, 200, { sha256: h, matches: true, deal: d.address, dealUrl: `https://explorer.solana.com/address/${d.address}?cluster=devnet`, at: hit.at, kind: hit.kind,
            tx: hit.tx ? { signature: hit.tx, url: explorer(hit.tx) } : null, bytes: hit.bytes,
            howToCheck: `curl -s "https://northstar.16-192-237-212.sslip.io/api/evidence/${h}?raw=1" | sha256sum  # must print ${h}`,
            layout: hit.kind === "round" ? "JSON array: [vessel Telegraph receipt, port Telegraph receipt, vessel answer, verdict code]" : "JSON of the supplier verdict" });
        }
      }
      return send(res, 404, { error: "No round with that evidence hash on this Northstar instance." });
    }
    if (u.pathname === "/api/sell-abroad/examples") { try { return send(res, 200, JSON.parse(fs.readFileSync(path.join(path.dirname(WEB), "docs", "sell-abroad.json"), "utf8"))); } catch { return send(res, 404, { error: "no saved runs" }); } }
    if (u.pathname === "/api/sell-abroad" && req.method === "POST") {
      let raw = ""; for await (const c of req) { raw += c; if (raw.length > 6000) break; }
      let b = {}; try { b = JSON.parse(raw || "{}"); } catch {}
      if (!byoAllowed(req)) return send(res, 429, { error: "Live checks are capped (each one buys real Telegraph answers and a Seed model call). Showing the saved live runs instead." });
      const s = (v, n) => String(v ?? "").slice(0, n);
      const specs = {}; for (const [k, v] of Object.entries(b.product?.specs || {}).slice(0, 12)) specs[s(k, 40)] = s(v, 120);
      const o = b.order || {};
      const input = { market: s(b.market, 2).toUpperCase(), targetMargin: num(b.targetMargin, 0, 0.9) ?? 0.3,
        product: { name: s(b.product?.name, 120), madeIn: s(b.product?.madeIn, 40), seller: s(b.product?.seller, 160) || null, specs },
        order: { quantity: num(o.quantity, 1, 1e7), unitPrice: num(o.unitPrice, 0.0001, 1e9), quoteCurrency: s(o.quoteCurrency || "USD", 3).toUpperCase(), buyerCurrency: s(o.buyerCurrency || "USD", 3).toUpperCase(),
          freight: num(o.freight, 0, 1e8) || 0, hs: s(o.hs, 14), originCountry: s(o.originCountry, 40), supplier: s(o.supplier, 80) || null, supplierCountry: s(o.supplierCountry || o.originCountry, 40), destination: s(o.destination, 40) },
        competitors: (Array.isArray(b.competitors) ? b.competitors : []).slice(0, 5).map((c) => ({ name: s(c.name, 80), price: num(c.price, 0, 1e6), currency: s(c.currency, 3), url: /^https:\/\//.test(c.url || "") ? s(c.url, 200) : null })),
        storeChecks: (Array.isArray(b.storeChecks) ? b.storeChecks : []).slice(0, 3).map((x) => ({ product: s(x.product, 80), store: s(x.store, 60) })) };
      if (!input.product.name || !input.order.quantity || !input.order.unitPrice || !input.order.destination) return send(res, 400, { error: "Product name, quantity, unit price and destination port are required." });
      try { return send(res, 200, await sellAbroad(input)); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u.pathname === "/api/chain-deal") return send(res, 200, await readDeal(u.searchParams.get("address")));
    if (u.pathname === "/api/demo" && req.method === "POST") {
      let raw = ""; for await (const c of req) { raw += c; if (raw.length > 2000) break; }
      let body = {}; try { body = JSON.parse(raw || "{}"); } catch {}
      const [c, b] = await openDemo(body); return send(res, c, b);
    }
    let f = path.normalize(path.join(WEB, u.pathname === "/" ? "index.html" : u.pathname));
    if (!f.startsWith(WEB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 404, { error: "not found" });
    return send(res, 200, fs.readFileSync(f), TYPES[path.extname(f).slice(1)] || "application/octet-stream");
  } catch (e) { return send(res, 500, { error: e.message }); }
}).listen(PORT, "127.0.0.1", () => console.log(`northstar on 127.0.0.1:${PORT}, agent every ${TICK_MIN} min`));

setInterval(runTick, TICK_MIN * 60000);
coveredPorts().catch(() => {}); setInterval(() => coveredPorts().catch(() => {}), 9 * 60000); // keep the port list warm
setTimeout(runTick, 5000);
