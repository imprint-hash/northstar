// "Sell it abroad" (Telegraph use case #35, international merchant intelligence).
// After "Before you order" says what a product really costs landed, this step answers the merchant's next
// question: what should I list it at in that market, what must the listing say there, and is it true?
//
//   1. Landed cost per unit, from beforeYouOrder (Telegraph FX x2 + Quay port delay + supplier screen + official duty).
//   2. Competitor prices: asked on Telegraph (LIVE_SHELF_PRICE), and read straight from the store's own public
//      product page where it allows it. Prices the merchant typed are used too, but labelled as unverified.
//   3. Market requirements for that market and product type, from the official rules (cited, plain code).
//   4. Plain code writes the English listing from those facts only; ByteDance Seed, bought on Telegraph from
//      Truvian's Seed translation miner, localises it (German, French, Dutch).
//   5. A different Telegraph seller translates it back to English, and plain code checks every number and claim
//      against the facts and the market's must-say list. The supplier's own product text gets the same check.
import { ask } from "./telegraph.mjs";
import { beforeYouOrder, dutyMarket, findPort } from "./landed.mjs";

export const ATLAS = "4961";                 // Atlas: LIVE_SHELF_PRICE from a store's public catalogue
const r2 = (n) => Math.round(n * 100) / 100;

// --- market rules (official sources, cited) --------------------------------------------------------------
export const VAT = { UK: 0.20, DE: 0.19, FR: 0.20, NL: 0.21, US: 0 };
const LANG = { UK: "en-GB", US: "en-US", DE: "de-DE", FR: "fr-FR", NL: "nl-NL" };
export const MARKET_NAME = { UK: "United Kingdom", US: "United States", DE: "Germany", FR: "France", NL: "Netherlands" };

// Requirements by market and product type. `must` items have to appear in the listing text (checked by
// keyword); `before` items are things to have in hand before selling (shown, not checked in the text).
const RULES = {
  apparel: {
    match: (hs) => /^6[12]/.test(hs),
    UK: { must: [{ id: "fibre", text: "Fibre composition in full (e.g. 100% cotton)", keys: [/\d+\s?%\s*(cotton|polyester|elastane|viscose|wool|linen)/i], src: "Textile Products (Labelling and Fibre Names) Regulations 2012" }],
          before: [{ text: "Fibre label sewn into the garment", src: "https://www.gov.uk/guidance/textile-labelling" }] },
    EU: { must: [{ id: "fibre", text: "Fibre composition in the buyer's language (e.g. 100 % Baumwolle)", keys: [/\d+\s?%\s*(baumwolle|polyester|elasthan|viskose|wolle|leinen|coton|katoen|cotton)/i], src: "Regulation (EU) No 1007/2011" },
               { id: "gpsr", text: "Manufacturer or EU responsible person, name and postal address", keys: [/(hersteller|verantwortlich|responsible person|fabricant|fabrikant)/i], src: "Regulation (EU) 2023/988 (GPSR), Art. 19" }],
          before: [{ text: "An EU-based responsible person for the product", src: "https://eur-lex.europa.eu/eli/reg/2023/988/oj" }] },
    US: { must: [{ id: "fibre", text: "Fibre content by percentage", keys: [/\d+\s?%\s*(cotton|polyester|spandex|rayon|wool|linen)/i], src: "Textile Fiber Products Identification Act (FTC)" },
                 { id: "origin", text: "Country of origin (e.g. Made in Vietnam)", keys: [/made in|imported/i], src: "16 CFR 303.33" }],
          before: [{ text: "RN number or company name on the label", src: "https://www.ftc.gov/business-guidance/resources/threading-your-way-through-labeling-requirements-under-textile-wool-acts" }] },
  },
  audio: {
    match: (hs) => /^85(17|18)/.test(hs),
    UK: { must: [{ id: "mark", text: "UKCA or CE marking stated", keys: [/\b(ukca|ce)\b/i], src: "Radio Equipment Regulations 2017" },
                 { id: "weee", text: "Free take-back of old electricals (WEEE)", keys: [/(weee|take.?back|recycl)/i], src: "WEEE Regulations 2013, reg. 43" }],
          before: [{ text: "Declaration of conformity and WEEE producer registration", src: "https://www.gov.uk/guidance/radio-equipment-regulations-2017" }] },
    EU: { must: [{ id: "mark", text: "CE marking stated", keys: [/\bce\b/i], src: "Radio Equipment Directive 2014/53/EU" },
                 { id: "gpsr", text: "Manufacturer or EU responsible person, name and postal address", keys: [/(hersteller|verantwortlich|responsible person|fabricant|fabrikant)/i], src: "Regulation (EU) 2023/988 (GPSR), Art. 19" },
                 { id: "weee", text: "WEEE registration number (Germany: WEEE-Reg.-Nr.) and take-back note", keys: [/(weee|elektroaltger|rücknahme|ruecknahme)/i], src: "ElektroG §6 (Germany) / Directive 2012/19/EU" }],
          before: [{ text: "EU declaration of conformity, WEEE and battery producer registration", src: "https://eur-lex.europa.eu/eli/dir/2014/53/oj" }] },
    US: { must: [{ id: "fcc", text: "FCC compliance stated", keys: [/\bfcc\b/i], src: "47 CFR Part 15" }],
          before: [{ text: "FCC equipment authorisation for the radio", src: "https://www.fcc.gov/oet/ea" }] },
  },
};
export function requirementsFor(hs, market) {
  const code = String(hs || "").replace(/\D/g, "");
  const region = market === "UK" || market === "US" ? market : "EU";
  for (const [type, r] of Object.entries(RULES)) if (r.match(code)) return { type, ...r[region] };
  return { type: "other", must: [], before: [{ text: "Product-specific rules not covered here: check before listing", src: null }] };
}

// Words a listing may only use when the facts back them.
const CLAIMS = [
  { re: /\b(waterproof|wasserdicht|étanche|waterdicht)\b/i, ok: (f) => /IPX?[78]/i.test(String(f.specs?.water_rating || "")), why: "says waterproof, but the spec has no IPX7/IPX8 rating" },
  { re: /\b(organic|bio|biologisch|ökologisch)\b/i, ok: (f) => /organic|bio|gots/i.test(JSON.stringify(f.specs || {})), why: "claims organic, but the spec doesn't say so" },
  { re: /\b(best|beste[nrs]?|no\.?\s?1|#1|number one|meilleur)\b/i, ok: () => false, why: "makes an unprovable 'best / number one' claim" },
  { re: /\b(free (shipping|delivery)|kostenlose[rn]? (versand|lieferung)|gratis versand|livraison gratuite)\b/i, ok: (f) => Boolean(f.freeShipping), why: "promises free shipping, which the merchant didn't offer" },
  { re: /\b(guarantee|garantie)\b.*\b(\d+)\s*(year|jahr)/i, ok: (f) => Boolean(f.specs?.warranty_years), why: "states a warranty that isn't in the spec" },
  { re: /\b(eco|sustainable|nachhaltig|umweltfreundlich|climate.?neutral|klimaneutral)\b/i, ok: (f) => Boolean(f.specs?.sustainability), why: "makes an environmental claim the facts don't support" },
];

// Every number in a text, with decimal commas normalised (DE/FR "12,99" -> 12.99; "1.000" -> 1000).
export function numbersIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/\d+(?:[.,\s]\d{3})*(?:[.,]\d+)?/g)) {
    let s = m[0].replace(/\s/g, "");
    if (/^\d{1,3}([.,]\d{3})+$/.test(s) && !/[.,]\d{1,2}$/.test(s)) s = s.replace(/[.,]/g, "");   // thousands
    else s = s.replace(/\.(?=\d{3}\b)/g, "").replace(",", ".");
    const n = Number(s); if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

// --- the check (pure, tested) --------------------------------------------------------------------------
// listing: { title, bullets: [], description, price } ; facts: { specs, price, allowedNumbers: [], ... }
export function checkListing(listing, facts, reqs, back = null) {
  const text = [listing.title, ...(listing.bullets || []), listing.description, listing.compliance].filter(Boolean).join("\n");
  const issues = [];
  const allowed = new Set((facts.allowedNumbers || []).map((n) => r2(Number(n))));
  for (const n of numbersIn(text)) if (!allowed.has(r2(n))) issues.push({ kind: "number", text: `The listing says ${n}, which isn't in the facts.` });
  for (const c of CLAIMS) if (c.re.test(text) && !c.ok(facts)) issues.push({ kind: "claim", text: `The listing ${c.why}.` });
  for (const m of reqs.must || []) if (!m.keys.some((k) => k.test(text))) issues.push({ kind: "missing", text: `Missing for this market: ${m.text} (${m.src}).` });
  if (Number(listing.price) !== Number(facts.price)) issues.push({ kind: "price", text: `Listed price ${listing.price} is not the checked price ${facts.price}.` });
  // Back-translation from an independent Telegraph miner: its numbers must match the listing's numbers.
  if (back?.text) {
    const a = numbersIn(text).map(r2).sort((x, y) => x - y), b = numbersIn(back.text).map(r2).sort((x, y) => x - y);
    const lost = a.filter((n) => !b.includes(n));
    if (lost.length) issues.push({ kind: "translation", text: `The independent back-translation lost or changed: ${[...new Set(lost)].join(", ")}.` });
  }
  return { ok: issues.length === 0, issues };
}

// The price to list at: never below the margin floor; otherwise just under the verified competitor median.
// Consumer prices in the UK and EU include VAT, so the floor is grossed up.
export function pricePlan({ landedPerUnit, targetMargin = 0.3, market, competitors = [] }) {
  const vat = VAT[market] ?? 0;
  const floor = (landedPerUnit / (1 - targetMargin)) * (1 + vat);
  const verified = competitors.filter((c) => c.verified && c.price > 0).map((c) => c.price).sort((a, b) => a - b);
  const all = competitors.filter((c) => c.price > 0).map((c) => c.price).sort((a, b) => a - b);
  const pool = verified.length ? verified : all;
  const median = pool.length ? (pool.length % 2 ? pool[(pool.length - 1) / 2] : (pool[pool.length / 2 - 1] + pool[pool.length / 2]) / 2) : null;
  const up = (x) => r2(Math.max(0, Math.ceil(x - 0.99 - 1e-9)) + 0.99);     // smallest n.99 at or above x
  const down = (x) => r2(Math.max(0, Math.floor(x - 0.99 + 1e-9)) + 0.99);  // largest n.99 at or below x
  let price = median ? down(median - 0.01) : up(floor);   // just under the typical competitor price
  if (price < floor) price = up(floor);
  const net = price / (1 + vat);
  return { price, floor: r2(floor), vatRate: vat, competitorMedian: median == null ? null : r2(median), basedOn: verified.length ? "verified competitor prices" : all.length ? "competitor prices the merchant entered (unverified)" : "the margin floor only",
    marginAtPrice: Number((((net - landedPerUnit) / net) * 100).toFixed(1)), belowFloor: median != null && median < floor };
}

// --- writing and localising -----------------------------------------------------------------------------
// The English listing is written by plain code from the checked facts only (nothing to invent). For other
// languages it is translated by ByteDance Seed, bought on Telegraph from Truvian's Seed translation miner, and
// then translated back to English by a DIFFERENT Telegraph seller so the numbers can be compared.
export const SEED_MINER = process.env.SEED_MINER || "6267";   // "Truvian ByteDance Seed Translation" (seed-2-0-lite on BytePlus ModelArk)
const LANG_NAME = { "de-DE": "German", "fr-FR": "French", "nl-NL": "Dutch" };
const SYM = { GBP: "£", USD: "$", EUR: "€" };
const label = (k) => k.replace(/_/g, " ").replace(/\b(gsm|mm|usb)\b/gi, (m) => m.toUpperCase()).replace(/^./, (c) => c.toUpperCase());

export function writeListing(facts, reqs, market) {
  const sp = facts.specs || {};
  const money = market === "UK" || market === "US" ? `${SYM[facts.currency] || ""}${facts.price.toFixed(2)}` : `${facts.price.toFixed(2)} ${SYM[facts.currency] || facts.currency}`;
  const keySpecs = Object.entries(sp).filter(([k]) => !/^(marking|weee|care|sizes|colours|colors|fit)$/.test(k)).slice(0, 3).map(([k, v]) => /material/.test(k) ? String(v) : `${label(k)} ${v}`);
  const title = [facts.name, ...keySpecs].join(", ").slice(0, 120);
  const bullets = Object.entries(sp).filter(([k]) => !/^(marking|weee)$/.test(k)).slice(0, 6).map(([k, v]) => `${label(k)}: ${v}`);
  const description = `${facts.name}${facts.originName ? `, made in ${facts.originName}` : ""}. ${bullets.slice(0, 3).join(". ")}.`;
  const compliance = [];
  if (sp.material && reqs.type === "apparel") compliance.push(`Fibre composition: ${sp.material}`);
  if (facts.originName) compliance.push(`Made in ${facts.originName}`);
  if (sp.marking) compliance.push(`${sp.marking} marked`);
  if (sp.weee) compliance.push(`WEEE: ${sp.weee}`);
  if (facts.seller) compliance.push(`${market === "UK" || market === "US" ? "Seller" : "Manufacturer / EU responsible person"}: ${facts.seller}`);
  return { title, bullets, description, compliance: compliance.join(". "), price: facts.price, priceText: money, language: "en" };
}

const flatten = (l) => [l.title, ...(l.bullets || []), l.description, l.compliance].filter(Boolean);
async function localise(listing, lang) {
  // One Seed call for the whole listing: lines joined, split back after.
  const lines = flatten(listing);
  const t = await ask("LANGUAGE_TRANSLATION_GENERAL", { text: lines.join("\n"), target_language: LANG_NAME[lang] }, { miner: SEED_MINER });
  const out = String(t.result?.translation || "").split(/\n+/).map((x) => x.trim()).filter(Boolean);
  if (!t.ok || out.length < lines.length) return { error: t.ok ? `Seed returned ${out.length} of ${lines.length} lines` : String(t.error || "no answer").slice(0, 160), receipt: t.receipt, miner: t.miner };
  const nb = listing.bullets.length;
  return { listing: { title: out[0], bullets: out.slice(1, 1 + nb), description: out[1 + nb], compliance: out.slice(2 + nb).join(" "), price: listing.price, language: lang },
    miner: t.miner, receipt: t.receipt, ms: t.ms };
}
async function backTranslate(listing) {
  // A different seller than the one that translated (the network's general model), so the check is independent.
  const t = await ask("LANGUAGE_TRANSLATION_GENERAL", { text: flatten(listing).join("\n").slice(0, 1800), target_language: "English" });
  return { text: t.result?.translation || t.result?.brief || "", miner: t.miner, receipt: t.receipt, ok: t.ok && Boolean(t.result?.translation || t.result?.brief) };
}

// --- gather, write, check ------------------------------------------------------------------------------
async function competitorPrices(competitors = [], storeChecks = []) {
  const rows = [];
  // Telegraph first: what the network can tell a merchant about a competitor's shelf price today.
  const asks = await Promise.all(storeChecks.map((s) => ask("LIVE_SHELF_PRICE_GENERAL", { product: s.product, store: s.store }, { miner: s.miner || ATLAS }).then((a) => ({ s, a }))));
  for (const { s, a } of asks) {
    const p = Number(a.result?.price);
    rows.push({ name: `${s.product} @ ${s.store}`, price: a.ok && p > 0 ? p : null, currency: a.result?.currency || null, verified: a.ok && p > 0, source: `Telegraph LIVE_SHELF_PRICE (${a.miner || s.miner || ATLAS})`, receipt: a.receipt, error: a.ok ? (p > 0 ? null : "answered with no price") : String(a.error || "").slice(0, 140) });
  }
  // Prices the merchant entered: re-read from the store's own public page where it allows it (Shopify .json).
  for (const c of competitors) {
    let verified = false, price = Number(c.price) || null, note = c.simulated ? "example figure (simulated), not verified" : "entered by the merchant, not verified";
    const host = (() => { try { return new URL(c.url).hostname; } catch { return ""; } })();
    if (c.url && /^https:/.test(c.url) && host.includes(".") && !/^[\d.]+$|^\[|localhost|\.local$|\.internal$/i.test(host)) {   // public store pages only
      try {
        const u = new URL(c.url); const r = await fetch(`${u.origin}${u.pathname.replace(/\/$/, "")}.json`, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15e3) });
        if (r.ok) { const j = await r.json(); const v = Number(j?.product?.variants?.[0]?.price); if (v > 0) { note = Math.abs(v - (price || v)) / v > 0.02 ? `store page says ${v}, merchant entered ${price}` : "read from the store's own product page"; price = v; verified = true; } }
        else note = `store page refused (${r.status}); merchant's figure, not verified`;
      } catch { note = "store page unreachable; merchant's figure, not verified"; }
    }
    rows.push({ name: c.name, price, currency: c.currency || null, verified, source: c.url || "merchant", note });
  }
  return rows;
}

export async function sellAbroad(input) {
  const t0 = Date.now();
  const market = String(input.market || "").toUpperCase();
  if (!MARKET_NAME[market]) throw new Error(`Market must be one of ${Object.keys(MARKET_NAME).join(", ")}`);
  const port = findPort(input.order.destination);
  if (!port) throw new Error(`Unknown destination port "${input.order.destination}"`);
  const region = dutyMarket(port.code);
  if ((market === "UK" && region !== "UK") || (market === "US" && region !== "US") || (!["UK", "US"].includes(market) && region !== "EU"))
    throw new Error(`Goods for ${MARKET_NAME[market]} should land at a port in that market (got ${port.names[0]}).`);

  const [order, comps] = await Promise.all([beforeYouOrder(input.order), competitorPrices(input.competitors, input.storeChecks)]);
  const reqs = requirementsFor(input.order.hs, market);
  const plan = pricePlan({ landedPerUnit: order.result.perUnit, targetMargin: input.targetMargin ?? 0.3, market, competitors: comps });
  const facts = { name: input.product.name, specs: input.product.specs || {}, originName: input.product.madeIn, seller: input.product.seller || null,
    price: plan.price, currency: order.result.currency, freeShipping: Boolean(input.freeShipping) };
  facts.allowedNumbers = [plan.price, ...numbersIn(JSON.stringify(facts.specs)), ...numbersIn(String(facts.seller || "")), ...numbersIn(facts.name)];

  // Plain code writes the English listing; Seed (via Telegraph) localises it; another seller back-translates; code checks.
  const english = writeListing(facts, reqs, market);
  let listing = english, back = null, seedRun = null;
  if (!/^en/.test(LANG[market])) {
    seedRun = await localise(english, LANG[market]);
    if (seedRun.listing) { listing = seedRun.listing; back = await backTranslate(listing); }
  }
  const check = seedRun?.error ? { ok: false, issues: [{ kind: "translation", text: `The Seed translation failed: ${seedRun.error}.` }] } : checkListing(listing, facts, reqs, back);
  // The supplier's own product text, checked against the same facts and the market's rules.
  const supplierText = input.supplierText ? checkListing({ description: input.supplierText, price: facts.price }, facts, { must: [] }) : null;
  const telegraphReceipts = [...order.telegraph.receipts,
    ...comps.filter((c) => c.receipt).map((c) => ({ intent: "LIVE_SHELF_PRICE_GENERAL", receipt: c.receipt, priceUsdc: 0.01 })),
    ...[seedRun, back].filter((x) => x?.receipt).map((x) => ({ intent: "LANGUAGE_TRANSLATION_GENERAL", miner: x.miner, receipt: x.receipt, priceUsdc: 0 }))];
  return {
    at: new Date().toISOString(), ms: Date.now() - t0, market: MARKET_NAME[market], language: LANG[market],
    product: input.product, landed: { perUnit: order.result.perUnit, currency: order.result.currency, duty: order.result.duty, dutyRate: order.result.dutyRate, delayDays: order.result.delayDays, decision: order.result.decision, conditions: order.result.conditions },
    competitors: comps, price: plan, requirements: { mustSay: reqs.must.map(({ text, src }) => ({ text, src })), before: reqs.before },
    english, listing, verdict: check.ok ? "READY TO PUBLISH" : "FIX BEFORE PUBLISHING", issues: check.issues, backTranslation: back,
    supplierText: supplierText && { text: input.supplierText, ok: supplierText.ok, issues: supplierText.issues.filter((i) => i.kind !== "price") },
    telegraph: { purchases: telegraphReceipts.length, costUsdc: Number(telegraphReceipts.reduce((s, x) => s + (x.priceUsdc || 0), 0).toFixed(3)), receipts: telegraphReceipts },
    seed: seedRun ? { via: "Telegraph", miner: seedRun.miner, model: "ByteDance seed-2-0-lite (BytePlus ModelArk)", receipt: seedRun.receipt || null, ms: seedRun.ms || null, error: seedRun.error || null } : null,
  };
}
