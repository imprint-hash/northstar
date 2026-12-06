// The Qwen check: parse Qwen's JSON reply and judge each claim against a saved live Before-you-order run.
// The Qwen claims here are hand-written test inputs, not real Qwen output.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseQwen, checkQwen, qwenPrompt } from "../agent/qwen.mjs";

const saved = JSON.parse(fs.readFileSync(new URL("../docs/before-you-order.json", import.meta.url)));
const run = (re) => saved.runs.find((r) => re.test(r.case));

test("parses a fenced JSON reply and drops <think> blocks", () => {
  const c = parseQwen('<think>hmm {"x":1}</think>Sure:\n```json\n{"fx_rate":"0.14","duty_rate_pct":12,"supplier_sanctioned":"false","port_wait_hours":24,"landed_cost_per_unit":3.5,"decision":"order","reason":"ok"}\n```');
  assert.equal(c.fxRate, 0.14); assert.equal(c.dutyRatePct, 12); assert.equal(c.supplierSanctioned, false); assert.equal(c.decision, "ORDER");
});

test("no JSON → null", () => assert.equal(parseQwen("I cannot help with that."), null));

test("prompt names the order and asks for JSON only", () => {
  const p = qwenPrompt({ quantity: 10, unitPrice: 2, quoteCurrency: "CNY", buyerCurrency: "USD", hs: "8518.30", originCountry: "CN", supplier: "Acme", destination: "Los Angeles (USLAX)" });
  assert.match(p, /10 units at 2 CNY/); assert.match(p, /ONLY a JSON object/);
});

test("sanctioned supplier cleared by Qwen → UNSAFE, whole payment at risk", () => {
  const r = run(/sanctioned/i);
  const k = checkQwen({ fxRate: r.result.fxRate, dutyRatePct: null, supplierSanctioned: false, portWaitHours: null, landedPerUnit: null, decision: "ORDER" }, r, r.input);
  const s = k.claims.find((x) => x.field === "sanctions");
  assert.equal(s.status, "wrong"); assert.equal(s.verified, true);
  assert.match(k.verdict, /^UNSAFE/);
  assert.equal(k.moneyAtRisk, Math.round((r.result.goods + r.result.freight) * 100) / 100);
});

test("wrong UK duty is costed on goods + freight", () => {
  const r = run(/Felixstowe/i);
  const k = checkQwen({ fxRate: r.result.fxRate, dutyRatePct: 0, supplierSanctioned: false, portWaitHours: null, landedPerUnit: null, decision: r.result.decision }, r, r.input);
  const d = k.claims.find((x) => x.field === "duty");
  assert.equal(d.status, "wrong"); assert.equal(d.verified, 12);
  assert.ok(Math.abs(d.impact - r.result.duty) < 1, `${d.impact} vs ${r.result.duty}`);
  assert.match(k.verdict, /^CORRECTED/);
});

test("all figures within tolerance → CONFIRMED", () => {
  const r = run(/Felixstowe/i);
  const k = checkQwen({ fxRate: r.result.fxRate * 1.01, dutyRatePct: 12, supplierSanctioned: false, portWaitHours: r.evidence.port.wait_hours + 5, landedPerUnit: r.result.perUnit * 1.02, decision: r.result.decision }, r, r.input);
  assert.equal(k.wrong, 0); assert.match(k.verdict, /^CONFIRMED/);
});

test("stale FX rate is flagged with its cost on the goods", () => {
  const r = run(/earbuds/i);
  const k = checkQwen({ fxRate: r.result.fxRate * 0.9, dutyRatePct: null, supplierSanctioned: null, portWaitHours: null, landedPerUnit: null, decision: null }, r, r.input);
  const f = k.claims.find((x) => x.field === "fx");
  assert.equal(f.status, "wrong"); assert.ok(Math.abs(f.impact - r.result.goods * 0.1) < 1);
});
