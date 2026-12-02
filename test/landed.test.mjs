import test from "node:test";
import assert from "node:assert/strict";
import { landed, parseRate } from "../agent/landed.mjs";

const LA = { code: "USLAX", names: ["Los Angeles"] }, RTM = { code: "NLRTM", names: ["Rotterdam"] };
const base = { quantity: 1000, unitPrice: 60, quoteCurrency: "CNY", buyerCurrency: "USD", freight: 1800, assumedRate: 0.15, salePrice: 19.99, targetMargin: 0.3, originCountry: "CN" };
const fx = (a, b = a) => ({ rates: [{ rate: a }, { rate: b }], independent: { rate: a } });

test("US duty rates parse from the official schedule text", () => {
  assert.equal(parseRate("Free"), 0);
  assert.equal(parseRate("4.9%"), 0.049);
  assert.equal(parseRate("2.6¢/kg + 4.3%"), 0.043);
  assert.equal(parseRate("$1.20/doz."), null);
});

test("landed cost adds goods, freight, duty and the cost of waiting at a congested port", () => {
  const r = landed({ ...base, destination: LA }, { fx: fx(0.15), port: { wait_hours: 48, congestion_level: "high", vessels_waiting: 30 }, duty: { rate: 0.049 }, supplier: { verdict: { ok: true } } });
  assert.equal(r.goods, 9000);
  assert.equal(r.duty, Math.round((9000 + 1800) * 0.049 * 100) / 100);
  assert.equal(r.delayDays, 2);
  assert.ok(r.delayCost > 0);
  assert.equal(r.total, Math.round((9000 + 1800 + r.duty + r.delayCost) * 100) / 100);
});

test("a blocked supplier means don't order, whatever the margin", () => {
  const r = landed({ ...base, destination: LA }, { fx: fx(0.15), port: { wait_hours: 0 }, duty: { rate: 0 }, supplier: { verdict: { ok: false, flags: [{ text: "On the OFAC SDN list." }] } } });
  assert.equal(r.decision, "DON'T ORDER");
});

test("a negative margin means don't order", () => {
  const r = landed({ ...base, salePrice: 9, destination: LA }, { fx: fx(0.15), port: { wait_hours: 0 }, duty: { rate: 0 } });
  assert.equal(r.decision, "DON'T ORDER");
  assert.ok(r.margin < 0);
});

test("FX sources that disagree by more than 1% become a condition to lock the rate", () => {
  const r = landed({ ...base, destination: LA }, { fx: fx(0.15, 0.153), port: { wait_hours: 0 }, duty: { rate: 0 } });
  assert.ok(r.conditions.some((c) => /Lock the exchange rate/.test(c)));
});

test("a planned rate more than 2% off today's is flagged, and the without-Telegraph number uses it", () => {
  const r = landed({ ...base, assumedRate: 0.14, destination: LA }, { fx: fx(0.15), port: { wait_hours: 0 }, duty: { rate: 0 } });
  assert.ok(r.flags.some((f) => /rate you planned/.test(f.text)));
  assert.equal(r.withoutTelegraph.total, 1000 * 60 * 0.14 + 1800);
  assert.ok(r.difference.total > 0);
});

test("China origin into the US flags Section 301; a market outside US/UK/EU flags its duty as unchecked", () => {
  const us = landed({ ...base, destination: LA }, { fx: fx(0.15), port: { wait_hours: 0 }, duty: { rate: 0 } });
  assert.ok(us.conditions.some((c) => /Section 301/.test(c)));
  const sg = landed({ ...base, destination: { code: "SGSIN", names: ["Singapore"] } }, { fx: fx(0.15), port: { wait_hours: 0 }, duty: null });
  assert.equal(sg.duty, null);
  assert.ok(sg.conditions.some((c) => /not checked here/.test(c)));
});

test("EU and UK duty apply on the CIF value, and a cheaper trade-agreement rate is a condition, not an assumption", () => {
  const duty = { rate: 0.12, general: "12.00 %", preferential: { origin: "VN", general: "0.00 %", rate: 0 } };
  const eu = landed({ ...base, originCountry: "VN", destination: RTM }, { fx: fx(0.15), port: { wait_hours: 0 }, duty });
  assert.equal(eu.dutyMarket, "EU");
  assert.equal(eu.duty, Math.round((9000 + 1800) * 0.12 * 100) / 100);
  assert.ok(eu.conditions.some((c) => /proof of origin/.test(c)));
  const uk = landed({ ...base, originCountry: "VN", destination: { code: "GBFXT", names: ["Felixstowe"] } }, { fx: fx(0.15), port: { wait_hours: 0 }, duty: { rate: 0.12, general: "12.00 %" } });
  assert.equal(uk.dutyMarket, "UK");
  assert.ok(uk.duty > 0);
  assert.ok(!uk.conditions.some((c) => /proof of origin/.test(c)));
});

test("same currency needs no FX and a clean, profitable order is ORDER", () => {
  const r = landed({ quantity: 100, unitPrice: 5, quoteCurrency: "USD", buyerCurrency: "USD", freight: 100, salePrice: 20, targetMargin: 0.3, originCountry: "VN", destination: LA },
    { fx: { rates: [{ rate: 1 }] }, port: { wait_hours: 0, congestion_level: "low" }, duty: { rate: 0 }, supplier: { verdict: { ok: true } } });
  assert.equal(r.decision, "ORDER");
});
