<p align="center"><img src="web/logo.svg" width="96" alt="Northstar"></p>

# Northstar

**Pay your supplier when the ship docks.**

An importer paying an overseas supplier has two bad options today: pay up front and trust, or pay a bank for a letter of credit and wait 30–60 days of paperwork. Northstar is the third option. The buyer's USDC sits in a **Solana escrow** tied to one ship, one port and a deadline. Northstar checks the supplier, then watches the real ship from live AIS radio through **Telegraph**. The money moves to the supplier only when the vessel is verified stopped in the destination port, and goes back to the buyer if it never arrives.

> **For judges:** on 29 December 2026 Northstar moved to a new server. If our submission shows a link with `16-192-237-212` in it, please use **https://northstar.185-183-182-28.sslip.io** instead. It is the same app with the same deals and evidence.

- **Live:** https://northstar.185-183-182-28.sslip.io. Press *Open a live demo deal* (Northstar picks a real cargo ship about to reach a port), or use **Create your own deal**: pick a port Quay can see, choose a cargo ship heading there right now, name your supplier and lock the payment (test USDC on devnet).
- **Escrow program (Solana devnet):** [`AQUt6WJcig7EFaq5rJsCYZze2onSRmFitte8yzdnsKgc`](https://explorer.solana.com/address/AQUt6WJcig7EFaq5rJsCYZze2onSRmFitte8yzdnsKgc?cluster=devnet)
- **Ship intelligence:** [Quay](https://github.com/imprint-hash/quay), our Telegraph miner for `LIVE_PORT_CONGESTION` (live AIS, 128 ports). Since 30 December 2026 Northstar asks Quay for ship positions directly, not through Telegraph, because Quay's main ship feed closed and many positions in the new one may not be resold
- **Telegraph Season II:** Mission 08 Commodities, route 2 (cargo and counterparty provenance, settled), plus use cases #58 (Before you order) and #35 (Sell it abroad), and independent verification of Qwen outputs for Alibaba's trade customers. Apps & Agents track.

## How a deal runs

1. **Lock.** The buyer opens a deal: USDC moves into a program-owned vault. The program can do exactly two things with it: pay the seller fixed at opening (only on the verifier's signature, only before the deadline) or refund the buyer (anyone can trigger it, only after the deadline). Northstar cannot send it anywhere else.
2. **Check the supplier and the ship.** Paid Telegraph asks: `CORPORATE_REGISTRY_LOOKUP_GENERAL` (registry id, active?) and `SANCTIONS_SCREENING_MATCH_GENERAL`, plus a second opinion from the **US Treasury OFAC SDN list itself** (downloaded daily, ~19,600 entries): the supplier by name, and **the ship by MMSI** (838 sanctioned ships carry one). A match on either source, or an inactive company, blocks the deal; the money stays locked and goes home at the deadline.
3. **Watch the ship.** Every 10 minutes: the ship's position (asked from Quay directly, by MMSI) and `LIVE_PORT_CONGESTION_GENERAL` (bought on Telegraph from Quay). Each change of situation is written on-chain (`record_check`) with a hash of the Telegraph receipts.
4. **Settle.** Release needs **two different AIS reports, heard at least 30 minutes apart, both showing the ship stopped inside the port's release zone**, and a second vessel source that does not disagree. Then the verifier signs `release` with the evidence hash. Otherwise: hold, and say why.

| Situation | Decision |
|---|---|
| Ship far away / still moving in port | `HOLD` (`AT_SEA`, `ARRIVING`) |
| First stopped fix in port | `HOLD` (`IN_PORT_CONFIRMING`) until a second fix 30+ min later |
| Fix older than 60 min | `HOLD` (`STALE_FIX`) |
| Not heard for 6 h | `HOLD` (`DARK`): a ship that goes dark is a risk signal |
| Second source puts the ship 5+ km away | `HOLD` (`SOURCES_CONFLICT`) |
| Supplier sanctioned (miner **or** OFAC list) / inactive | blocked; refund at the deadline |
| Ship itself on the OFAC list (by MMSI) | blocked (`VESSEL_SANCTIONED`) |
| Miner says clear, OFAC lists the name | blocked, and `SANCTIONS_SOURCES_DISAGREE` is shown |
| Two stopped fixes in port, sources agree | `RELEASE` → supplier paid |

## Before you order (use case #58: global trade profitability and market access)

Before a buyer commits to an order, Northstar answers: *what will this really cost, landed, and is there anything stopping it?* Enter a supplier's quote (quantity, unit price, currency, HS code, origin, supplier, destination port) on the live site under **Before you order**, or `POST /api/before-you-order`.

- **Exchange rate**, bought from **two Telegraph FX miners** and checked against an independent source (open.er-api.com). Any answer more than 3% off is thrown out and shown as rejected.
- **Destination port congestion**, bought from Quay: ships waiting and hours, turned into the delay to plan for and the cost of capital tied up while the ship waits.
- **Supplier check**: company registry + sanctions miner, plus the US Treasury OFAC list as a second opinion. A match on either blocks the order.
- **Import duty for the US, UK and EU** from official schedules: the **USITC Harmonized Tariff Schedule** (US; China-origin goods get a Section 301 flag) and HMRC's **UK Online Trade Tariff** (UK, and its XI service for the **EU Common Customs Tariff**). For the UK and EU it takes the third-country rate and shows the origin country's trade-agreement rate as a condition ("needs proof of origin"), never as an assumption. Other markets get "duty not checked" as an open requirement (never a guess).
- **Result**: landed cost per unit, delay, margin, open requirements and a decision (*order / order with conditions / don't order*), **next to what the same buyer would have concluded without Telegraph** (their planned rate, no duty, no delay, no supplier screen).

**Live runs** ([`docs/before-you-order.json`](docs/before-you-order.json), every answer with its Telegraph receipt):

| Case | With Telegraph | Without |
|---|---|---|
| 1,000 wireless earbuds, China → Los Angeles | **order with conditions**: today's CNY rate is 7.4% off the buyer's plan, so $10.82/unit not $10.20 (+$622); US duty "Free" (HTS 8518.30.20) but a Section 301 check is outstanding; LA moderate congestion, ~1 day | order at $10.20 |
| 500 t fuel oil, PJSC Rosneft → Rotterdam | **don't order**: sanctions miner and OFAC list both match | order (margin looked fine) |
| 5,000 cotton T-shirts, Vietnam → Rotterdam | **order with conditions**: Rotterdam severely congested (52 ships, ~29 h); EU duty still to confirm | order |
| 3,000 cotton T-shirts, Vietnam → Felixstowe (UK), 2 Dec | **order with conditions**: UK duty 12% (code 6109100090) = £1,206, £3.75/unit landed not £3.43; 0% possible under the UK–Vietnam deal **only with proof of origin**, so ask the supplier first | order at £3.43 |
| 3,000 cotton T-shirts, Vietnam → Rotterdam (EU), 2 Dec | **order with conditions**: EU duty 12% = €1,359, €4.23/unit landed not €3.78; 0% under the EU–Vietnam deal with proof of origin | order at €3.78 |

**Which FX sellers can be trusted for this job** (same run, 1,000 CNY → USD, independent rate 0.15006): PREFLIGHT, FinWire and LiveCert agree within 0.2%; **Open ER-API USD answered 1 (ignores the amount), FX Rate Mirror answered 1,359.91 (806% too high, the same number for every pair), Frankfurter returned nothing.** A buyer who trusted a random FX seller could have mispriced the order ninefold; Northstar only uses answers that agree with an independent source.

Cost of evidence: 5 Telegraph purchases, about $0.05 per check.

## Checking Qwen's answer (Alibaba: independent verification of Qwen outputs)

Many buyers now just ask an AI model what an order will cost. Northstar asks **Alibaba's Qwen** (`qwen3.8-max`) the same Before-you-order question at the same time, then checks **every figure Qwen gives** against the receipted Telegraph answers and official sources above: exchange rate (two FX miners + open.er-api.com), import duty (USITC / UK / EU tariff schedules), supplier sanctions (sanctions miner + US Treasury OFAC list), port wait (Quay's live AIS) and landed cost. Each claim is marked right or wrong, with what the wrong figure would have cost. Code: [`agent/qwen.mjs`](agent/qwen.mjs) (the check is pure and tested in [`test/qwen.test.mjs`](test/qwen.test.mjs)); Qwen's raw reply is saved with every run.

**Live runs, 7 Dec** ([`docs/qwen-check.json`](docs/qwen-check.json); the five Before-you-order cases re-run live, 25 Telegraph purchases, 0.25 USDC):

| Order | Qwen said | Checked | At stake |
|---|---|---|---|
| 1,000 earbuds, China → Los Angeles | ORDER; CNY rate 0.138, duty 3.4%, port wait 24 h | rate **0.150** (8% off), HTS 8518.30 duty **Free** + Section 301 to confirm, **44 h** wait → order **with conditions** | **$721** on the goods |
| 500 t fuel oil, PJSC Rosneft → Rotterdam | DON'T ORDER: sanctioned | **right**: sanctions miner and OFAC both match | none |
| 5,000 T-shirts, Vietnam → Rotterdam | ORDER | figures right; Northstar adds the open conditions (Rotterdam congestion, EU duty) | none |
| 3,000 T-shirts, Vietnam → Felixstowe (UK) | ORDER; landed £3.45 | duty 12% right, but landed **£3.71** (7% low), port wait 5 h not 36 h | **£780** |
| 3,000 T-shirts, Vietnam → Rotterdam (EU) | ORDER; **0% duty** "under the EU–Vietnam deal" | EU duty is **12%**; 0% only with proof of origin from the supplier | **€1,440** |

**Result: 14 of 28 figures wrong, and the wrong call on 4 of 5 orders** (Qwen said "order" where the checked answer is "order only once these conditions are met"). Qwen was fast (about 3 s) and got the big picture right, including the sanctioned supplier; the misses are exactly the live, changing facts (today's rate, today's port queue) and fine print (a trade-agreement rate that needs proof of origin) that a model can't know from memory. That is what Telegraph is for: Qwen explains, Telegraph's paid, receipted answers make the numbers safe to act on.

## Sell it abroad (use case #35: international merchant intelligence)

Once goods have a landed cost, the merchant's next questions are: *what do I sell it for in that market, what must the listing say there, and is the listing true?* On the live site under **Sell it abroad**, or `POST /api/sell-abroad`.

- **Price**: never under the margin floor (landed cost, target margin and the market's VAT), otherwise just under the typical competitor. Competitor prices are asked on Telegraph (`LIVE_SHELF_PRICE`) and re-read from the store's own public product page where it allows it; figures the merchant types in are used but labelled unverified.
- **Listing**: written by plain code from the checked facts only, so nothing is invented. For Germany, France and the Netherlands it is translated by **ByteDance Seed** (seed-2-0-lite), **bought on Telegraph from Truvian's Seed translation miner** (6267), then **translated back by a different Telegraph seller**, and every number is compared.
- **Must-say list for that market**, from the official rules: fibre composition (UK Textile Labelling Regs 2012, EU 1007/2011, US Textile Act), the EU responsible person (GPSR 2023/988 Art. 19), UKCA/CE and WEEE take-back for electronics, FCC for the US. A listing missing one is "fix before publishing".
- **Claim check**, plain code: every number must be in the facts; "waterproof" needs IPX7+, "organic" needs it in the spec, and "best / number one", "free shipping", eco claims and warranties are blocked unless a fact backs them. The supplier's own product text gets the same check.

**Live runs** ([`docs/sell-abroad.json`](docs/sell-abroad.json), every answer with its Telegraph receipt):

| Case | Landed | List at | Listing | Supplier's text, flagged |
|---|---|---|---|---|
| 3,000 cotton T-shirts, Vietnam → Felixstowe, sold in the UK | £3.69 (12% UK duty) | **£11.99** (floor £6.81) | ready to publish | "200 gsm" (spec says 180), "organic", "best", "free shipping", "eco-friendly" |
| Same T-shirts → Rotterdam, sold in Germany | €4.25 (12% EU duty) | **€13.99** (floor €7.78) | German by Seed via Telegraph; back-translated by Praman Desk's seller, all numbers match; fibre and EU responsible person present | "number one seller in Europe" |
| 1,000 wireless earbuds, China → Felixstowe, sold in the UK | £8.34 (UK duty 0%) | **£33.99** (floor £16.68) | UKCA and WEEE take-back present | "IPX7 waterproof" (spec IPX4), "50 hours" (spec 8 / 32), "best sound" |

**What the network could and couldn't answer** (3 Dec): no Telegraph seller returned a competitor's shelf price. The default route answered `null`; Atlas (4961) reads Shopify catalogues but every store tried refused it (403/429/520); Shelf Truth (6213) was down. So the competitor prices in these runs are **simulated** (typed in, and labelled so in the output and on the page). Freight quotes from ChainSight came back as 4,200 and then 2,000 for the same lane with no currency, so Northstar uses the merchant's own freight figure. Translation is where the network is strong: Seed kept every figure (9,99 €, 100 %, 180 g/m², 30 °C).

## Check any on-chain record yourself

Every `record_check` and `release` carries a 32-byte evidence hash. The exact bytes behind it are published at **`/api/evidence/<hash>`** (and as raw bytes with `?raw=1`), linked as *evidence* next to each on-chain record on the page. Anyone (the buyer, the supplier, whoever finances the cargo) can recompute it:

```bash
curl -s "https://northstar.185-183-182-28.sslip.io/api/evidence/<hash>?raw=1" | sha256sum
```

and compare with the hash in the deal account on Solana. Round bytes are the JSON array `[vessel Telegraph receipt, port Telegraph receipt, vessel answer, verdict code]`; a blocked supplier's bytes are the JSON of the verdict.

## What it costs and what it earns

**Who pays:** small importers and online sellers buying from factories in China and Vietnam. Each deal is too small for a bank's letter of credit to make sense, and too big to pay up front on trust.

**What it costs Northstar to run (measured, not estimated):**

| Job | Telegraph answers bought | Cost per job |
|---|---|---|
| Settle one shipment (supplier check + a ship round every 10 min until it docks) | 13–30 rounds on the 4 released deals | **$0.26–$0.65** per deal (deals of 2,500–7,200 test USDC) |
| Before you order (FX ×2, port, registry, sanctions) | 5 | **about $0.05** |
| Sell it abroad (the above, plus shelf-price asks, Seed translation, back-translation) | 7 | **about $0.05** (Truvian's Seed translation is free to call) |

Solana fees on devnet are a few thousandths of a cent per record.

**How it would charge:**
- **Escrow:** 0.25% of the deal, minimum $10. On a $5,000 order that's $12.50 against under $1 of evidence. A bank letter of credit typically costs around 1% plus fixed fees and weeks of paperwork.
- **Before you order:** $2 per check.
- **Sell it abroad:** $5 per product per market.

The cost of evidence is under 5% of each price, so the margin holds even at ten times today's Telegraph prices.

**What the live runs caught** (from [`docs/before-you-order.json`](docs/before-you-order.json) and [`docs/sell-abroad.json`](docs/sell-abroad.json)):
- **$622 on one earbud order:** the buyer's planned CNY rate was 7.4% off today's.
- **£1,206 and €1,359 of import duty** a quote-only plan left out on 3,000 T-shirts (12% UK and EU duty), plus the proof-of-origin step that could make it 0%.
- **An order blocked:** the supplier was on the sanctions list (two sources agreed).
- **A listing that would have broken UK consumer law:** the supplier's "IPX7 waterproof, 50 hours" for IPX4 earbuds with 8 h (32 h with case) battery.

**What's not proven yet:** no paying customer; settlement runs on Solana devnet with test USDC; competitor prices in the Sell-it-abroad runs are simulated. Takar (Bangdrop's Trade Assurance demo) uses Quay as one of its two AIS sources.

## Problems met on real ships, and the fix

- **Two ships called ELISE, 780 km apart.** Asking by name returned the wrong one. Deals now store the MMSI and ask by it.
- **Hamburg's docks are 100 km up the Elbe** from the anchorage Quay counts congestion in. Ports now have berth zones (Hamburg, Shanghai Waigaoqiao, Houston) as well as anchorage zones.
- **The same AIS report counted twice.** The first live payout (MONTEVERDI, Antwerp, 25 Nov) released after the ship had stopped transmitting: one report, seen on two rounds 30 min apart. The ship was stopped in port, but the rule promised two reports; it now compares the reports' own timestamps (regression test added).
- **A sanctions miner cleared a listed company.** Asked about "PAO Sovcomflot" (written word for word as an alias on the OFAC SDN list), the Telegraph sanctions miner answered `matched: false`; it also matched "Garantex" to a different company, "GARANT-SV". Northstar now checks the official OFAC list too and blocks if either source lists the name. Live run: [`docs/sanctions-second-opinion.json`](docs/sanctions-second-opinion.json).
- **Telegraph trims answers to the intent's schema** (no `nav_status`), so "moored" can't be read; arrival is "stopped inside the zone on two fixes 30+ minutes apart" instead.

## Proof

- [`docs/e2e-devnet.json`](docs/e2e-devnet.json), live on devnet: open → record check → **a stranger's release refused** → verifier release (seller +120) · **refund before the deadline refused** → **release after the deadline refused** → refund (buyer +50).
- `npm test`: 54 tests (7 on checking Qwen's answer) (10 on Sell it abroad: number and claim checks in English and German, must-say rules, back-translation drift, pricing; 9 on the Before-you-order landed-cost maths, incl. UK/EU duty and trade-agreement conditions), including 8 on real OFAC rows (Sovcomflot under its PAO alias, Garantex by alias, a sanctioned tanker by MMSI). Decision tests (arrival rule, stale fixes, dark ships, unknown ports, sanctions, second-source agreement and conflict, swapped coordinates).
- Every round on the live site shows the Telegraph receipt for each answer and the Solana transaction for each on-chain record.

## Telegraph purchases

All asks go through an **Anjoman API key** (account escrow) to `backend.telegraphprotocol.com/engine/ask/{miner}`, falling back to the devnode with the x402 escrow scheme. Pinned miners were chosen from probes of the live network: registry → PREFLIGHT (real registry ids), sanctions → ChainSight, vessel and port → Quay. Cost of evidence: about $0.04 per supplier check and $0.02 per 10-minute ship round.

## Run it

```bash
npm install
npm test
# devnet setup (test token, SOL for the demo wallets): keys in ~/.northstar/{deployer,verifier,buyer,seller}.json
node agent/setup-demo.mjs
ANJOMAN_KEY_FILE=~/.northstar/anjoman.key node agent/server.mjs   # web + API + agent loop on 127.0.0.1:8090
```

The program builds in CI (`.github/workflows/build-program.yml`, `cargo-build-sbf`, Anchor 1.2.2) and deploys with `solana program deploy`.

Demo deals use a devnet test token ("test USDC", minted by Northstar) and the demo suppliers are real companies checked live; no real goods or money move. MIT licensed.
