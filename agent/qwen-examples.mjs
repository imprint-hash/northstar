// Live runs of "Checking Qwen's answer": node agent/qwen-examples.mjs  ->  docs/qwen-check.json
// Re-runs the saved Before-you-order cases live: every Telegraph answer is bought again with its receipt,
// Qwen (Alibaba Cloud Model Studio) answers the same order, and each of Qwen's figures is checked.
import fs from "node:fs";
import path from "node:path";
import { beforeYouOrder } from "./landed.mjs";
import { qwenConfigured } from "./qwen.mjs";

if (!qwenConfigured()) { console.error("Set QWEN_API_KEY (or QWEN_KEY_FILE)"); process.exit(1); }
const here = path.dirname(new URL(import.meta.url).pathname);
const saved = JSON.parse(fs.readFileSync(path.join(here, "..", "docs", "before-you-order.json"), "utf8"));
const runs = [];
for (const s of saved.runs) {
  const input = { ...s.input, destination: String(s.input.destination).replace(/\s*\(.*\)$/, "") };
  try {
    const r = await beforeYouOrder(input);
    runs.push({ case: s.case, ...r });
    const k = r.qwen?.check;
    console.log(s.case, "->", r.result.decision, "| Qwen:", r.qwen?.claims?.decision, "|", k ? `${k.right}/${k.checked} right, ${k.moneyAtRisk} ${k.currency} at stake, ${k.verdict}` : r.qwen?.error);
  } catch (e) { console.log(s.case, "FAILED", e.message); runs.push({ case: s.case, error: e.message }); }
}
const ok = runs.filter((r) => r.qwen?.check);
const summary = {
  cases: runs.length, qwenAnswered: ok.length,
  claimsChecked: ok.reduce((n, r) => n + r.qwen.check.checked, 0), claimsWrong: ok.reduce((n, r) => n + r.qwen.check.wrong, 0),
  unsafe: ok.filter((r) => /^UNSAFE/.test(r.qwen.check.verdict)).map((r) => r.case),
  atStake: ok.map((r) => ({ case: r.case, amount: r.qwen.check.moneyAtRisk, currency: r.qwen.check.currency })),
  telegraphPurchases: runs.reduce((n, r) => n + (r.telegraph?.purchases || 0), 0),
  telegraphCostUsdc: Number(runs.reduce((n, r) => n + (r.telegraph?.costUsdc || 0), 0).toFixed(3)),
};
console.log(summary);
fs.writeFileSync(path.join(here, "..", "docs", "qwen-check.json"), JSON.stringify({ note: "Live runs of Checking Qwen's answer: the Before-you-order cases re-run live. Qwen's reply (raw text included) is checked claim by claim against receipted Telegraph answers and official sources.", at: new Date().toISOString(), model: ok[0]?.qwen.model || null, summary, runs }, null, 1));
console.log("saved docs/qwen-check.json");
