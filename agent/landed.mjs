// "Before you order": the landed cost and market-access check for an international purchase.
// Every live fact is bought through Telegraph with a receipt (FX from two independent miners, port
// congestion at the destination from Quay, supplier registry + sanctions), cross-checked against an
// independent source (open.er-api.com for FX, the official US, UK and EU tariff schedules for duty, the US Treasury
// OFAC list for sanctions). The arithmetic is plain code: no model invents a number.
import { ask, QUAY } from "./telegraph.mjs";
import { checkSupplier } from "./checks.mjs";
import { askQwen, checkQwen, qwenConfigured } from "./qwen.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const PORTS = (() => { const p = require("./ports.cjs"); return Array.isArray(p) ? p : p.PORTS || Object.values(p).find(Array.isArray); })();

// Two FX miners that each answered correctly in our probes, from different upstream sources.
export const FX_MINERS = [{ id: "20260828", name: "PREFLIGHT" }, { id: "7321", name: "FinWire" }];
export const FX_TOLERANCE = 0.03;   // an FX answer more than 3% off the independent rate is thrown out
const DAY_RATE = 0.10 / 365;           // cost of capital tied up in stock while a ship waits, 10% a year
const r2 = (n) => Math.round(n * 100) / 100;

export function findPort(q) {
  const n = String(q || "").toLowerCase().trim();
  return PORTS.find((p) => p.code.toLowerCase() === n || p.names.some((x) => x.toLowerCase() === n)) || null;
}

// --- independent sources -------------------------------------------------------------------------
export async function fxIndependent(from, to) {
  const r = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`, { signal: AbortSignal.timeout(20e3) });
  const j = await r.json();
  const rate = j?.rates?.[to];
  return rate ? { source: "open.er-api.com", rate, asOf: j.time_last_update_utc } : null;
}

// Official US Harmonized Tariff Schedule (USITC). General (MFN) duty for the HS code; China-origin goods
// may also carry Section 301 duty under chapter 99 (9903.88.xx), which is flagged as an open requirement.
export async function usDuty(hs) {
  const code = String(hs || "").replace(/[^\d.]/g, "");
  if (!code) return null;
  const r = await fetch(`https://hts.usitc.gov/reststop/search?keyword=${encodeURIComponent(code)}`, { signal: AbortSignal.timeout(20e3) });
  const rows = await r.json();
  const digits = code.replace(/\./g, "");
  const line = rows.filter((x) => String(x.general || "").trim() && String(x.htsno).replace(/\./g, "").startsWith(digits.slice(0, 6)))
    .sort((a, b) => String(b.htsno).length - String(a.htsno).length)[0];
  if (!line) return null;
  return { source: "USITC Harmonized Tariff Schedule", hts: line.htsno, description: line.description, general: line.general, rate: parseRate(line.general) };
}
// UK and EU import duty from the UK government's Online Trade Tariff (free, official, no key). Its "xi" service
// (Northern Ireland) applies the EU's Common Customs Tariff, so one source covers both markets. We take the
// third-country (MFN, "ERGA OMNES") rate, and report the origin country's preferential rate separately because a
// trade-agreement rate only applies with proof of origin.
const EU = new Set(["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE"]);
export function dutyMarket(portCode) {
  const c = String(portCode || "").slice(0, 2).toUpperCase();
  if (c === "US") return "US";
  if (c === "GB") return "UK";
  if (EU.has(c)) return "EU";
  return null;
}
const TT = "https://www.trade-tariff.service.gov.uk";
const ttGet = async (path) => {
  const r = await fetch(`${TT}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20e3) });
  if (!r.ok) throw new Error(`trade tariff ${r.status}`);
  return r.json();
};
export async function ukEuDuty(hs, market, origin) {
  const digits = String(hs || "").replace(/\D/g, "");
  if (digits.length < 6) return null;
  const svc = market === "EU" ? "/xi" : "";
  // Find the leaf commodity code under the HS heading; prefer the general "Other" line over special-use lines.
  const head = await ttGet(`${svc}/api/v2/headings/${digits.slice(0, 4)}`);
  const leaves = (head.included || []).filter((x) => x.type === "commodity" && x.attributes.leaf && String(x.attributes.goods_nomenclature_item_id).startsWith(digits.slice(0, Math.min(digits.length, 10))));
  const pick = leaves.find((x) => /^other$/i.test(String(x.attributes.description || "").trim())) || leaves[leaves.length - 1];
  if (!pick) return null;
  const code = pick.attributes.goods_nomenclature_item_id;
  const d = await ttGet(`${svc}/api/v2/commodities/${code}`);
  const inc = new Map((d.included || []).map((x) => [`${x.type}:${x.id}`, x]));
  let mfn = null, pref = null;
  for (const x of d.included || []) {
    if (x.type !== "measure") continue;
    const mt = x.relationships?.measure_type?.data?.id, geo = x.relationships?.geographical_area?.data?.id;
    const base = inc.get(`duty_expression:${x.relationships?.duty_expression?.data?.id}`)?.attributes?.base;
    if (mt === "103" && geo === "1011") mfn = base;
    if (mt === "142" && origin && geo === String(origin).toUpperCase()) pref = base;
  }
  if (mfn == null) return null;
  const rate = parseRate(mfn), prefRate = pref == null ? null : parseRate(pref);
  return {
    source: market === "EU" ? "EU Common Customs Tariff (via UK Online Trade Tariff, XI service)" : "UK Online Trade Tariff (HMRC)",
    market, commodity: code, description: d.data?.attributes?.formatted_description || pick.attributes.description,
    general: mfn, rate, preferential: pref == null ? null : { origin: String(origin).toUpperCase(), general: pref, rate: prefRate },
  };
}

export function parseRate(s) {
  if (!s) return null;
  if (/^free$/i.test(String(s).trim())) return 0;
  const m = String(s).match(/([\d.]+)\s*%/);
  return m ? Number(m[1]) / 100 : null;   // specific duties (per kg, per unit) are left to a broker: null
}

// --- the calculation (pure, tested) --------------------------------------------------------------
// input: { quantity, unitPrice, quoteCurrency, buyerCurrency, freight, assumedRate, salePrice, targetMargin,
//          originCountry, destination: port }
// intel: { fx: { rates: [{miner, rate}], independent }, port: { wait_hours, congestion_level, vessels_waiting },
//          duty: { rate, hts, general } | null, supplier: { verdict } }
export function landed(input, intel) {
  const q = Number(input.quantity), unit = Number(input.unitPrice);
  const rates = (intel.fx?.rates || []).filter((x) => x.rate > 0).map((x) => x.rate);
  const fxRate = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : intel.fx?.independent?.rate;
  const spread = rates.length > 1 ? (Math.max(...rates) - Math.min(...rates)) / Math.min(...rates) : 0;
  const goods = q * unit * fxRate;
  const freight = Number(input.freight || 0);
  const market = dutyMarket(input.destination?.code);
  const isUS = market === "US";
  const dutyRate = market ? intel.duty?.rate ?? null : null;
  const duty = dutyRate == null ? null : (goods + freight) * dutyRate;   // UK/EU duty is on CIF value; for the US freight is shown as a cap
  const waitDays = Math.max(0, Number(intel.port?.wait_hours || 0) / 24);
  const delayCost = (goods + freight) * DAY_RATE * waitDays;
  const total = goods + freight + (duty || 0) + delayCost;
  const perUnit = total / q;

  const flags = [], conditions = [];
  const sv = intel.supplier?.verdict;
  if (sv && sv.ok === false) flags.push({ level: "block", text: `Supplier check failed: ${(sv.flags || []).map((f) => f.text).join(" ") || "not cleared"}` });
  if (spread > 0.01) conditions.push(`Lock the exchange rate: the two FX sources differ by ${(spread * 100).toFixed(1)}%.`);
  if (input.assumedRate && fxRate && Math.abs(fxRate - input.assumedRate) / input.assumedRate > 0.02)
    flags.push({ level: "warn", text: `The rate you planned with (${input.assumedRate}) is ${(((fxRate - input.assumedRate) / input.assumedRate) * 100).toFixed(1)}% off today's (${Number(fxRate.toPrecision(4))}).` });
  if (market && dutyRate == null) conditions.push(`${market} duty for this HS code is not a simple percentage: get a customs broker's quote before ordering.`);
  if (!market) conditions.push(`Import duty for ${input.destination?.names?.[0] || "this market"} is not checked here (only US, UK and EU tariffs are): confirm it before ordering.`);
  const pref = market && market !== "US" ? intel.duty?.preferential : null;
  if (pref && pref.rate != null && dutyRate != null && pref.rate < dutyRate && duty != null)
    conditions.push(`${pref.origin} origin can pay ${pref.general} instead of ${intel.duty.general} under the ${market}'s trade agreement, saving about ${(input.buyerCurrency || "")} ${r2(duty - (goods + freight) * pref.rate)}, but only with valid proof of origin from the supplier. Ask for it before you order.`);
  if (isUS && /^(cn|china)$/i.test(String(input.originCountry || "")))
    conditions.push("China origin: Section 301 additional duty may apply (US chapter 99, 9903.88.xx). Confirm the list for this HTS code.");
  if (/high|severe/i.test(intel.port?.congestion_level || "")) conditions.push(`${input.destination?.names?.[0]} is congested now (${intel.port.vessels_waiting} ships waiting, about ${Math.round(intel.port.wait_hours)} h): add the delay to the delivery date you promise.`);

  let margin = null;
  if (input.salePrice) margin = (Number(input.salePrice) - perUnit) / Number(input.salePrice);
  let decision = "ORDER";
  if (flags.some((f) => f.level === "block")) decision = "DON'T ORDER";
  else if (margin != null && margin < 0) decision = "DON'T ORDER";
  else if ((margin != null && input.targetMargin && margin < Number(input.targetMargin)) || conditions.length || flags.length) decision = "ORDER WITH CONDITIONS";

  // What the same buyer would have concluded without Telegraph: their planned rate, no duty, no delay,
  // no supplier screen.
  const naiveGoods = q * unit * Number(input.assumedRate || fxRate);
  const naive = naiveGoods + freight;
  const naiveMargin = input.salePrice ? (Number(input.salePrice) - naive / q) / Number(input.salePrice) : null;

  return {
    currency: input.buyerCurrency, fxRate: fxRate && Number(fxRate.toFixed(6)), fxSpread: Number((spread * 100).toFixed(2)),
    goods: r2(goods), freight: r2(freight), duty: duty == null ? null : r2(duty), dutyRate, dutyMarket: market, delayDays: Number(waitDays.toFixed(1)), delayCost: r2(delayCost),
    total: r2(total), perUnit: r2(perUnit), margin: margin == null ? null : Number((margin * 100).toFixed(1)),
    decision, flags, conditions,
    withoutTelegraph: { total: r2(naive), perUnit: r2(naive / q), margin: naiveMargin == null ? null : Number((naiveMargin * 100).toFixed(1)), decision: naiveMargin != null && naiveMargin < 0 ? "DON'T ORDER" : "ORDER" },
    difference: { perUnit: r2(perUnit - naive / q), total: r2(total - naive) },
  };
}

// Ask several FX miners the same question and score each against the independent source: shows which
// sellers on the network can be trusted for this job (and which would have mispriced the order).
export async function fxSurvey(from, to, miners) {
  const independent = await fxIndependent(from, to).catch(() => null);
  const out = [];
  for (const m of miners) {
    const a = await ask("CURRENCY_EXCHANGE_CONVERT", { from_currency: from, to_currency: to, amount: 1000 }, { miner: m });
    const v = Number(a?.result?.converted_amount);
    const rate = a?.ok && v > 0 ? v / 1000 : null;
    out.push({ minerId: m, miner: a?.miner || null, answeredFor1000: a?.ok ? v : null, rate, offPct: rate && independent?.rate ? Number((((rate - independent.rate) / independent.rate) * 100).toFixed(2)) : null,
      usable: Boolean(rate && independent?.rate && Math.abs(rate - independent.rate) / independent.rate <= FX_TOLERANCE), receipt: a?.receipt || null, error: a?.ok ? null : String(a?.error || "").slice(0, 120) });
  }
  return { pair: `${from}->${to}`, independent, miners: out };
}

// --- gather live intelligence and compute --------------------------------------------------------
export async function beforeYouOrder(input) {
  const port = findPort(input.destination);
  if (!port) throw new Error(`Unknown destination port "${input.destination}"`);
  const from = String(input.quoteCurrency || "USD").toUpperCase(), to = String(input.buyerCurrency || "USD").toUpperCase();
  const t0 = Date.now();
  const fxAsk = (miner) => ask("CURRENCY_EXCHANGE_CONVERT", { from_currency: from, to_currency: to, amount: 1000 }, { miner: miner.id });
  // Qwen answers the same question in parallel, from memory; its figures are checked below.
  const qwenP = input.qwen !== false && qwenConfigured() ? askQwen({ ...input, destination: `${port.names[0]} (${port.code})` }) : Promise.resolve(null);
  const [fx1, fx2, portAns, independent, duty, supplier] = await Promise.all([
    from === to ? null : fxAsk(FX_MINERS[0]),
    from === to ? null : fxAsk(FX_MINERS[1]),
    ask("LIVE_PORT_CONGESTION_GENERAL", { port: port.names[0] }, { miner: QUAY }),
    from === to ? { source: "same currency", rate: 1 } : fxIndependent(from, to).catch(() => null),
    dutyMarket(port.code) === "US" ? usDuty(input.hs).catch(() => null)
      : dutyMarket(port.code) ? ukEuDuty(input.hs, dutyMarket(port.code), input.originCountry).catch(() => null) : null,
    input.supplier ? checkSupplier({ supplier: input.supplier, supplierCountry: input.supplierCountry || input.originCountry }) : null,
  ]);
  const rateOf = (a) => { const v = Number(a?.result?.converted_amount); return a?.ok && v > 0 ? v / 1000 : null; };
  const rates = from === to ? [{ miner: "same currency", rate: 1 }] : [fx1, fx2].map((a, i) => {
    const rate = rateOf(a), off = rate && independent?.rate ? Math.abs(rate - independent.rate) / independent.rate : 0;
    return { miner: FX_MINERS[i].name, rate: off > FX_TOLERANCE ? null : rate, answered: rate, rejected: off > FX_TOLERANCE ? `${(off * 100).toFixed(1)}% off the independent rate` : null, receipt: a?.receipt || null };
  });
  const intel = { fx: { rates, independent }, port: portAns?.ok ? portAns.result : null, duty, supplier };
  const result = landed({ ...input, destination: port }, intel);
  // Each Telegraph answer agrees with the independent source?
  const fxCheck = independent?.rate ? rates.filter((x) => x.rate).map((x) => ({ miner: x.miner, diffPct: Number((((x.rate - independent.rate) / independent.rate) * 100).toFixed(2)) })) : [];
  const receipts = [fx1, fx2, portAns, supplier?.registry, supplier?.sanctions].filter((a) => a && a.receipt).map((a) => ({ intent: a.intent, miner: a.miner, receipt: a.receipt, priceUsdc: a.priceUsdc }));
  const out = {
    at: new Date().toISOString(), input: { ...input, destination: `${port.names[0]} (${port.code})` }, ms: Date.now() - t0,
    result, evidence: {
      fx: { telegraph: rates, independent, agreement: fxCheck },
      port: portAns?.ok ? { miner: portAns.miner, ...portAns.result, receipt: portAns.receipt } : { error: portAns?.error },
      duty, supplier: supplier ? { verdict: supplier.verdict, ofac: supplier.ofac?.matched ?? null } : null,
    },
    telegraph: { purchases: receipts.length, costUsdc: Number(receipts.reduce((s, x) => s + (x.priceUsdc || 0), 0).toFixed(3)), receipts },
  };
  const qwen = await qwenP;
  if (qwen) out.qwen = { model: qwen.model, provider: qwen.provider, id: qwen.id, ms: qwen.ms, raw: qwen.raw, error: qwen.error,
    claims: qwen.claims, check: qwen.ok ? checkQwen(qwen.claims, out, input) : null };
  return out;
}
