import test from "node:test";
import assert from "node:assert/strict";
import { numbersIn, checkListing, pricePlan, requirementsFor } from "../agent/listing.mjs";

const tee = { specs: { material: "100% cotton", weight_gsm: 180 }, price: 9.99, allowedNumbers: [9.99, 100, 180] };
const ok = { title: "Crew neck T-shirt, 100% cotton, 180 gsm", bullets: ["100% cotton"], description: "Soft everyday tee.", compliance: "Fibre: 100% cotton", price: 9.99 };

test("numbers parse in English and German formats", () => {
  assert.deepEqual(numbersIn("£9.99, 180 gsm"), [9.99, 180]);
  assert.deepEqual(numbersIn("9,99 € und 1.000 Stück"), [9.99, 1000]);
  assert.deepEqual(numbersIn("100 % Baumwolle"), [100]);
});

test("a listing that only uses the facts passes", () => {
  const r = checkListing(ok, tee, requirementsFor("6109100010", "UK"));
  assert.equal(r.ok, true, JSON.stringify(r.issues));
});

test("an invented number is caught", () => {
  const r = checkListing({ ...ok, description: "Lasts 50 washes." }, tee, requirementsFor("6109", "UK"));
  assert.ok(r.issues.some((i) => i.kind === "number" && /50/.test(i.text)));
});

test("unbacked claims are caught: best, organic, free shipping", () => {
  const r = checkListing({ ...ok, description: "The best organic tee, with free shipping." }, tee, requirementsFor("6109", "UK"));
  assert.equal(r.issues.filter((i) => i.kind === "claim").length, 3);
});

test("organic is allowed when the spec says so", () => {
  const r = checkListing({ ...ok, description: "Organic cotton tee." }, { ...tee, specs: { ...tee.specs, material: "100% organic cotton (GOTS)" } }, requirementsFor("6109", "UK"));
  assert.equal(r.issues.filter((i) => i.kind === "claim").length, 0);
});

test("the EU listing must name the responsible person and the fibre in the local language", () => {
  const r = checkListing({ ...ok, compliance: "Material: 100% cotton" }, tee, requirementsFor("6109", "DE"));
  assert.ok(r.issues.some((i) => i.kind === "missing" && /responsible person/i.test(i.text)));
  const good = checkListing({ ...ok, compliance: "100 % Baumwolle. Hersteller: Example GmbH, Musterstr. 1, Berlin" }, { ...tee, allowedNumbers: [...tee.allowedNumbers, 1] }, requirementsFor("6109", "DE"));
  assert.ok(!good.issues.some((i) => i.kind === "missing"), JSON.stringify(good.issues));
});

test("a wrong price is caught", () => {
  const r = checkListing({ ...ok, price: 7.99 }, tee, requirementsFor("6109", "UK"));
  assert.ok(r.issues.some((i) => i.kind === "price"));
});

test("a back-translation that changes a number is caught", () => {
  const r = checkListing(ok, tee, requirementsFor("6109", "UK"), { text: "Crew neck T-shirt, 100% cotton, 160 gsm. 100% cotton. Soft. 100% cotton" });
  assert.ok(r.issues.some((i) => i.kind === "translation" && /180/.test(i.text)));
});

test("price: under the competitor median, never under the margin floor (VAT included)", () => {
  const p = pricePlan({ landedPerUnit: 3.75, targetMargin: 0.3, market: "UK", competitors: [{ price: 12, verified: true }, { price: 15, verified: true }, { price: 20, verified: true }] });
  assert.equal(p.floor, Math.round((3.75 / 0.7) * 1.2 * 100) / 100);   // 6.43
  assert.equal(p.price, 14.99);                                        // just under the £15 median
  const low = pricePlan({ landedPerUnit: 3.75, targetMargin: 0.3, market: "UK", competitors: [{ price: 5, verified: true }] });
  assert.equal(low.price, 6.99);                                       // floor wins
  assert.equal(low.belowFloor, true);
});

test("verified competitor prices beat unverified ones", () => {
  const p = pricePlan({ landedPerUnit: 2, market: "US", competitors: [{ price: 30, verified: false }, { price: 10, verified: true }] });
  assert.equal(p.basedOn, "verified competitor prices");
  assert.equal(p.price, 9.99);
});
