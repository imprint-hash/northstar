// Live runs for "Sell it abroad" (#35): node agent/sell-examples.mjs  ->  docs/sell-abroad.json
// Competitor prices marked "simulated" are typed in for the example (stores refused automated reads);
// every Telegraph answer, the Seed drafts and the check results are real and saved with their receipts.
import fs from "node:fs";
import path from "node:path";
import { sellAbroad } from "./listing.mjs";

const tee = {
  name: "Men's crew neck T-shirt",
  madeIn: "Vietnam",
  specs: { material: "100% cotton", fabric_weight: "180 gsm", fit: "regular", sizes: "S, M, L, XL, XXL", colours: "white, black, navy", care: "machine wash at 30 °C" },
};
const order = { quantity: 3000, unitPrice: 85000, quoteCurrency: "VND", freight: 2400, targetMargin: 0.35, hs: "6109.10", originCountry: "VN", supplier: "Viet Tien Garment", supplierCountry: "VN" };
const shopifyTee = [{ product: "t-shirt", store: "uk.gymshark.com" }, { product: "organic cotton tee", store: "wearpact.com" }];

const CASES = [
  { label: "3,000 cotton T-shirts from Vietnam, sold in the UK",
    input: { market: "UK", product: { ...tee, seller: "Northstar Demo Ltd, 1 Example Street, London EC1A 1AA" }, order: { ...order, buyerCurrency: "GBP", destination: "Felixstowe" }, targetMargin: 0.35,
      supplierText: "Best quality organic cotton T-shirt, eco-friendly, 200 gsm premium fabric, free shipping worldwide.",
      storeChecks: shopifyTee,
      competitors: [{ name: "Plain cotton crew tee (UK high street)", price: 12, currency: "GBP", simulated: true }, { name: "Basic tee 2-pack price per tee (UK marketplace)", price: 9.5, currency: "GBP", simulated: true }, { name: "Heavyweight cotton tee (UK brand)", price: 18, currency: "GBP", simulated: true }] } },
  { label: "The same T-shirts landed at Rotterdam, sold in Germany (German listing, back-translated on Telegraph)",
    input: { market: "DE", product: { ...tee, seller: "Northstar Demo GmbH, Beispielstraße 1, 10115 Berlin" }, order: { ...order, buyerCurrency: "EUR", destination: "Rotterdam" }, targetMargin: 0.35,
      supplierText: "Premium T-shirt, 100% cotton, 180 gsm, number one seller in Europe.",
      storeChecks: [],
      competitors: [{ name: "Basic Baumwoll-T-Shirt (DE marketplace)", price: 12.99, currency: "EUR", simulated: true }, { name: "Rundhals-T-Shirt (DE high street)", price: 14.99, currency: "EUR", simulated: true }, { name: "Schweres Baumwoll-Shirt (DE brand)", price: 24.95, currency: "EUR", simulated: true }] } },
  { label: "1,000 wireless earbuds from China, sold in the UK",
    input: { market: "UK", product: { name: "True wireless earbuds", madeIn: "China", seller: "Northstar Demo Ltd, 1 Example Street, London EC1A 1AA",
        specs: { bluetooth: "5.3", battery_life: "8 hours (32 hours with the case)", charging: "USB-C", water_rating: "IPX4", drivers: "10 mm", marking: "UKCA", weee: "Free take-back of your old electricals when you buy this product" } },
      supplierText: "IPX7 waterproof earbuds, 50 hours playtime, best sound in its class, CE FCC certified.",
      order: { quantity: 1000, unitPrice: 60, quoteCurrency: "CNY", buyerCurrency: "GBP", freight: 1400, hs: "8518.30", originCountry: "CN", supplier: "Anker Innovations", supplierCountry: "CN", destination: "Felixstowe" }, targetMargin: 0.4,
      storeChecks: [{ product: "earbuds", store: "jlabaudio.com" }],
      competitors: [{ name: "Budget ANC earbuds (UK marketplace)", price: 24.99, currency: "GBP", simulated: true }, { name: "Mid-range earbuds (UK retailer)", price: 34.99, currency: "GBP", simulated: true }, { name: "Brand earbuds (UK retailer)", price: 49.99, currency: "GBP", simulated: true }] } },
];

const runs = [];
for (const c of CASES) {
  try { const r = await sellAbroad(c.input); runs.push({ label: c.label, simulatedCompetitorPrices: true, request: c.input, ...r }); console.log(c.label, "->", r.verdict, r.price.price, r.issues.map((i) => i.text).join(" | ")); }
  catch (e) { console.log(c.label, "FAILED", e.message); runs.push({ label: c.label, error: e.message }); }
}
const out = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "docs", "sell-abroad.json");
fs.writeFileSync(out, JSON.stringify({ note: "Live runs of Sell it abroad (#35). SIMULATED: the competitor prices marked simulated (typed in, because the stores refused automated reads and no Telegraph seller returned a price; see competitors[].error) and the supplier product texts (typical supplier copy, written for the example). LIVE: every Telegraph answer with its receipt (FX, port congestion, supplier screen, shelf-price asks, the ByteDance Seed translation from Truvian's miner, the independent back-translation), official duty rates, and the plain-code check.", at: new Date().toISOString(), runs }, null, 1));
console.log("saved", out);
