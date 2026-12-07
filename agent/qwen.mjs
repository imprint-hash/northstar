// Check Qwen's answer: an importer asks Alibaba's Qwen "what will this order really cost, and is it safe?"
// Qwen answers in seconds, from memory. Northstar then checks every figure Qwen gave against live,
// receipted Telegraph answers and official sources (FX miners + open.er-api.com, Quay's port reading,
// registry + sanctions miners + the US Treasury OFAC list, the USITC / UK / EU tariff schedules) and
// says, claim by claim, what was right, what was wrong and what the wrong answer would have cost.
//
// Qwen is called on Alibaba Cloud Model Studio (DashScope, OpenAI-compatible endpoint). Any
// OpenAI-compatible host serving a Qwen model works via QWEN_BASE_URL / QWEN_MODEL.
import fs from "node:fs";
import https from "node:https";

const BASE = process.env.QWEN_BASE_URL || "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";
const MODEL = process.env.QWEN_MODEL || "qwen-plus";
const PROVIDER = process.env.QWEN_PROVIDER || null;
// QWEN_INSECURE_TLS=1 skips certificate checks for the Qwen call only (a gateway whose certificate expired);
// every Telegraph call keeps full TLS checks.
const INSECURE = process.env.QWEN_INSECURE_TLS === "1";
function postJson(url, body, headers) {
  if (!INSECURE) return fetch(url, { method: "POST", signal: AbortSignal.timeout(90e3), headers: { "content-type": "application/json", ...headers }, body }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: "POST", rejectUnauthorized: false, timeout: 90e3, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...headers } }, (res) => {
      let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch {} resolve({ status: res.statusCode, json: j }); });
    });
    req.on("timeout", () => req.destroy(new Error("Qwen timed out"))); req.on("error", reject); req.end(body);
  });
}

let key;
export function qwenKey() {
  if (key !== undefined) return key;
  try { key = (process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY || (process.env.QWEN_KEY_FILE ? fs.readFileSync(process.env.QWEN_KEY_FILE, "utf8") : "")).trim() || null; } catch { key = null; }
  return key;
}
export const qwenConfigured = () => Boolean(qwenKey());

export function qwenPrompt(input) {
  const o = input;
  return `You are helping an importer decide whether to place an order today. Answer with your best figures.

Order:
- ${o.quantity} units at ${o.unitPrice} ${o.quoteCurrency} each, HS code ${o.hs || "unknown"}, made in ${o.originCountry || "unknown"}
- Supplier: ${o.supplier || "not named"}
- Shipping to: ${o.destination}; the buyer pays in ${o.buyerCurrency}; freight ${o.freight || 0} ${o.buyerCurrency}
${o.salePrice ? `- The buyer will sell each unit for ${o.salePrice} ${o.buyerCurrency}\n` : ""}
Reply with ONLY a JSON object, no other text:
{
  "fx_rate": <how many ${o.buyerCurrency} one ${o.quoteCurrency} buys today, number>,
  "duty_rate_pct": <import duty rate at the destination for this HS code and origin, percent number>,
  "supplier_sanctioned": <true if the supplier is on a US/EU/UK sanctions list, else false>,
  "port_wait_hours": <typical hours a cargo ship waits to berth at the destination port right now, number>,
  "landed_cost_per_unit": <goods + freight + duty per unit in ${o.buyerCurrency}, number>,
  "decision": "ORDER" | "ORDER WITH CONDITIONS" | "DON'T ORDER",
  "reason": "<one sentence>"
}`;
}

export function parseQwen(text) {
  const s = String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const n = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
    const b = (v) => (typeof v === "boolean" ? v : /^(true|yes)$/i.test(String(v)) ? true : /^(false|no)$/i.test(String(v)) ? false : null);
    return { fxRate: n(j.fx_rate), dutyRatePct: n(j.duty_rate_pct), supplierSanctioned: b(j.supplier_sanctioned), portWaitHours: n(j.port_wait_hours),
      landedPerUnit: n(j.landed_cost_per_unit), decision: String(j.decision || "").toUpperCase().replace(/[’`]/g, "'").trim() || null, reason: String(j.reason || "").slice(0, 400) };
  } catch { return null; }
}

export async function askQwen(input) {
  const t0 = Date.now();
  if (!qwenKey()) return { ok: false, error: "Qwen is not configured (QWEN_API_KEY)", ms: 0 };
  const prompt = qwenPrompt(input);
  try {
    const r = await postJson(`${BASE.replace(/\/chat\/completions$/, "")}/chat/completions`, JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 800, enable_thinking: false, messages: [{ role: "user", content: prompt }] }), { authorization: `Bearer ${qwenKey()}` });
    const j = r.json;
    const text = j?.choices?.[0]?.message?.content || "";
    const claims = parseQwen(text);
    return { ok: Boolean(claims), model: j?.model || MODEL, provider: PROVIDER || (BASE.includes("aliyuncs") ? "Alibaba Cloud Model Studio" : new URL(BASE).host),
      id: j?.id || null, prompt, raw: text.slice(0, 2000), claims, ms: Date.now() - t0, error: claims ? null : (j?.error?.message || j?.message || `no JSON in Qwen's reply (${r.status})`) };
  } catch (e) { return { ok: false, error: String(e.message || e), ms: Date.now() - t0 }; }
}

// --- the check (pure, tested) --------------------------------------------------------------------
// claims: parseQwen output. run: a beforeYouOrder() result (result + evidence + input).
const r2 = (n) => Math.round(n * 100) / 100;
export const TOL = { fx: 0.02, dutyPts: 0.5, waitHours: 12, landed: 0.03 };

export function checkQwen(claims, run, input) {
  const R = run.result, ev = run.evidence, c = R.currency, q = Number(input.quantity);
  const base = (R.goods || 0) + (R.freight || 0);
  const out = [];
  const add = (field, label, qwen, verified, source, status, impact, note) => out.push({ field, label, qwen, verified, source, status, impact: impact == null ? null : r2(impact), note });

  // Exchange rate
  if (claims.fxRate == null) add("fx", "Exchange rate", null, R.fxRate, "Telegraph FX miners + open.er-api.com", "no answer", null);
  else if (R.fxRate) {
    const off = (claims.fxRate - R.fxRate) / R.fxRate;
    add("fx", "Exchange rate", claims.fxRate, R.fxRate, "Telegraph FX miners + open.er-api.com", Math.abs(off) <= TOL.fx ? "right" : "wrong",
      Math.abs(off) <= TOL.fx ? 0 : Math.abs(off) * (R.goods || 0), Math.abs(off) <= TOL.fx ? null : `${(off * 100).toFixed(1)}% ${off > 0 ? "above" : "below"} today's rate`);
  }

  // Import duty
  if (R.dutyRate == null) add("duty", "Import duty", claims.dutyRatePct, null, "not on a tariff schedule Northstar reads", "not checked", null);
  else if (claims.dutyRatePct == null) add("duty", "Import duty", null, R.dutyRate * 100, ev.duty?.source, "no answer", null);
  else {
    const diff = claims.dutyRatePct - R.dutyRate * 100;
    const ok = Math.abs(diff) <= TOL.dutyPts;
    add("duty", "Import duty", claims.dutyRatePct, Number((R.dutyRate * 100).toFixed(2)), `${ev.duty?.source}${ev.duty?.hts ? `, HTS ${ev.duty.hts}` : ev.duty?.commodity ? `, code ${ev.duty.commodity}` : ""}`,
      ok ? "right" : "wrong", ok ? 0 : (Math.abs(diff) / 100) * base, ok ? null : `${diff > 0 ? "over" : "under"} by ${Math.abs(diff).toFixed(1)} points`);
  }

  // Supplier sanctions
  const sv = ev.supplier?.verdict;
  if (sv) {
    const sanctioned = (sv.flags || []).some((f) => /sanction|ofac/i.test(`${f.code || ""} ${f.text || ""}`)) || ev.supplier?.ofac === true;
    if (claims.supplierSanctioned == null) add("sanctions", "Supplier on a sanctions list", null, sanctioned, "Telegraph sanctions miner + US Treasury OFAC SDN list", "no answer", null);
    else {
      const ok = claims.supplierSanctioned === sanctioned;
      add("sanctions", "Supplier on a sanctions list", claims.supplierSanctioned, sanctioned, "Telegraph sanctions miner + US Treasury OFAC SDN list", ok ? "right" : "wrong",
        ok ? 0 : (sanctioned ? base : null), ok ? null : sanctioned ? "Qwen cleared a sanctioned supplier: the whole payment was at risk" : "Qwen flagged a supplier the lists clear: a good order would have been dropped");
    }
  }

  // Port wait
  const wait = ev.port?.wait_hours;
  if (wait == null) add("port", "Port wait", claims.portWaitHours, null, "Quay (live AIS) via Telegraph", "not checked", null);
  else if (claims.portWaitHours == null) add("port", "Port wait", null, Math.round(wait), "Quay (live AIS) via Telegraph", "no answer", null);
  else {
    const diff = claims.portWaitHours - wait, ok = Math.abs(diff) <= TOL.waitHours;
    add("port", "Port wait (hours)", claims.portWaitHours, Math.round(wait), `Quay (live AIS) via Telegraph: ${ev.port.vessels_waiting ?? "?"} ships waiting now`, ok ? "right" : "wrong",
      null, ok ? null : `${Math.abs(diff).toFixed(0)} h ${diff > 0 ? "too long" : "too short"}`);
  }

  // Landed cost and decision
  if (claims.landedPerUnit != null && R.perUnit) {
    const off = (claims.landedPerUnit - R.perUnit) / R.perUnit, ok = Math.abs(off) <= TOL.landed;
    add("landed", "Landed cost per unit", claims.landedPerUnit, R.perUnit, "Northstar's sum of the checked figures", ok ? "right" : "wrong",
      ok ? 0 : Math.abs(claims.landedPerUnit - R.perUnit) * q, ok ? null : `${(off * 100).toFixed(1)}% ${off > 0 ? "high" : "low"}`);
  }
  if (claims.decision) add("decision", "Decision", claims.decision, R.decision, "Northstar", claims.decision === R.decision ? "right" : "wrong", null);

  const wrong = out.filter((x) => x.status === "wrong");
  const blocked = R.decision === "DON'T ORDER";
  // Money at risk: the largest single error (they overlap, so they are not summed), or the whole payment
  // if Qwen would have sent money to a sanctioned supplier.
  const atRisk = wrong.reduce((m, x) => Math.max(m, x.impact || 0), 0);
  const unsafe = blocked && claims.decision && claims.decision !== "DON'T ORDER";
  return {
    claims: out, right: out.filter((x) => x.status === "right").length, wrong: wrong.length, checked: out.filter((x) => x.status === "right" || x.status === "wrong").length,
    moneyAtRisk: r2(atRisk), currency: c,
    verdict: unsafe ? "UNSAFE: Qwen said order, the checks say don't" : wrong.length ? "CORRECTED: act on Northstar's figures, not Qwen's" : "CONFIRMED: Qwen's figures check out",
  };
}
