"use strict";
const assert = require("node:assert/strict"), path = require("node:path"), { spawn } = require("node:child_process");
if (process.env.CI !== "true" || !process.env.ZAT_CI_PLAYWRIGHT_MODULE) throw new Error("Isolated CI browser module required");
const { chromium } = require(process.env.ZAT_CI_PLAYWRIGHT_MODULE);
async function ready() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { const r = await fetch("http://127.0.0.1:3084/admin/login", { signal: AbortSignal.timeout(2000) }); if (r.ok) return; } catch { /* bounded startup retry */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw Error("Synthetic frontend did not start");
}
(async () => {
  const fixture = spawn(process.execPath, [path.resolve("scripts/receivings-browser-fixture.cjs")], { env: process.env, stdio: "inherit" });
  let browser;
  try {
    await ready(); browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route("**/*", route => { const url = new URL(route.request().url()); return ["127.0.0.1", "localhost"].includes(url.hostname) ? route.continue() : route.abort(); });
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    await page.goto("http://127.0.0.1:3083/__synthetic/admin");
    await page.getByRole("button", { name: "Record receipt for SYN-INV-A", exact: true }).click();
    let region = page.getByRole("region", { name: "Receivings for SYN-INV-A", exact: true });
    await region.getByRole("button", { name: "Add receivings", exact: true }).click();
    await region.getByLabel("Received amount (PKR)", { exact: true }).fill("0.11");
    assert.equal(await region.getByRole("button", { name: "Record invoice receipt", exact: true }).isEnabled(), false);
    await region.getByLabel("Received amount (PKR)", { exact: true }).fill("0.02");
    await region.getByLabel("Receipt method", { exact: true }).selectOption("CASH");
    await region.getByRole("checkbox").check();
    await region.getByText("Remaining after this receipt (PKR): 0.08", { exact: true }).waitFor();
    await region.getByRole("button", { name: "Record invoice receipt", exact: true }).click();
    await region.getByRole("alert").filter({ hasText: "Receipt was not confirmed" }).waitFor();
    await region.getByRole("button", { name: "Close receipt form", exact: true }).click();
    await page.getByRole("button", { name: "Record receipt for SYN-INV-B", exact: true }).click();
    region = page.getByRole("region", { name: "Receivings for SYN-INV-B", exact: true });
    await region.getByRole("button", { name: "Check saved receipt submission", exact: true }).click();
    await region.getByRole("alert").filter({ hasText: "does not confirm the selected invoice" }).waitFor();
    assert.equal(await region.getByRole("link", { name: "Review saved receipt", exact: true }).count(), 0);
    await page.reload();
    await page.getByRole("button", { name: "Record receipt for SYN-INV-A", exact: true }).click();
    region = page.getByRole("region", { name: "Receivings for SYN-INV-A", exact: true });
    await region.getByRole("button", { name: "Check saved receipt submission", exact: true }).click();
    await region.getByRole("status").filter({ hasText: "Receipt SYN-REC-1 confirmed: PKR 0.02, CASH" }).waitFor();
    assert.match(await region.getByRole("link", { name: "Review saved receipt", exact: true }).getAttribute("href"), /^\/admin\/manage\/receipts\?record=request_a{64}$/);
    assert.equal(await region.getByRole("button", { name: "Record invoice receipt", exact: true }).count(), 0);
    for (const width of [390, 320]) { await page.setViewportSize({ width, height: 900 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true); }
    await page.getByRole("button", { name: "Dark mode", exact: true }).click();
    assert.equal(await region.getByRole("status").isVisible(), true);
    const evidence = await (await fetch("http://127.0.0.1:3083/__synthetic/evidence")).json();
    assert.equal(evidence.fixtureOnly, true); assert.equal(evidence.source, process.env.REVIEW_SOURCE_SHA); assert.equal(evidence.commits, 1); assert.equal(evidence.receipts, 1);
    console.log("CI browser receivings PASS: exact remaining, overpayment rejected, lost reply, wrong-invoice recovery blocked, reload recovery, one synthetic receipt, desktop/mobile/dark.");
  } finally { if (browser) await browser.close(); fixture.kill("SIGTERM"); }
})().catch(error => { console.error(error); process.exitCode = 1; });
