# Final shared delivery checklist — 8 December 2026

This is the current remaining-work list. It supersedes older local-only deployment status in historical reviews. The shared travel workflow release and subsequent security patch are already live. Latest production merge: edf00d68c8f41b7119868859821082e37ed98758. Hostinger scan at22:28 reports no vulnerabilities. Both security-release CI runs and12 live probes passed.

## One remaining batch

| Area | Already delivered | Remaining work before claiming equivalence |
|---|---|---|
| Group tickets | Seat hold/confirm/release, scoped history and filters, category quotes, versioned flights, immutable allocation PDFs | Group-to-issued-ticket/passenger linkage; cabin/baggage/meal metadata; approved seat/pricing rules; reference/print comparison |
| Packages | Atomic components, supplier costs, flight controls, customer component PDF | Component-to-booking links without duplicate financial postings; reference form and print acceptance |
| Combined invoices and receipts | Customer/date-range statements; explicit multi-invoice allocation batches and PDFs; durable retry/recovery | Compare reference entry, history, filters and printed output |
| Currency and detailed ticket charges | Exact PKR prices, commercial references and independent nominal quote currencies | Persist and apply verified buying/selling currency, ROE, commission/tax/fee rules; do not infer accounting from labels |
| Hotels | Multi-stay/room/supplier pricing, meals/views, guest counts, cancellation deadline and PDFs | Mixed-customer attribution and reference status/metadata/print comparison |
| Visas | Multi-passenger financial invoice and commercial references | Party-per-passenger linkage; verified application linkage; reference form/print comparison |
| Transport | Multi-trip parties and prices, flights, allocation receipts, wholly-unpaid cancellation | Paid cancellation/refunds using explicit accounting rules; currency and reference/print comparison |
| Reports | Ledgers, trial balances, balance sheet, cash/bank flow, monthly P/L, airline ledger, scheduled services and voucher activity | Recovery/ageing definition, consultant/commission, GDS/BSP source mapping, sales reconciliation, nearby filters and all reference result/print comparison |
| Setup and all-screen matching | Existing authentication/roles/branches, Consultant/Shirka maintenance, accounting navigation | Company profile, language/theme, account/head presentation, module/field access mapping; desktop/mobile/print/empty/error comparison across59 reference destinations |

## Evidence boundary

The saved reference inventory establishes59 observed destinations and their visible labels/fields/filters. It does not establish private code/schema, financial formulas, successful writes, provider settlement, refunds or every generated report/print layout. Existing implementations and passing tests do not alone prove exact reference equivalence. No completion percentage or same-day guarantee is justified by this evidence.

## Shared verification and release gate

Keep all remaining changes on a shared reviewed branch. Reuse shared entry controls and financial services; do not require a new user prompt for each module. Check all59 destinations against the saved inventory, record exact differences and distinguish functionality from appearance. Verify transactional amounts, balanced journals, rollback/retry, branch/access scope and customer PDF redaction where changed. Run the relevant integrated database/browser/print checks, full exact-commit CI, both dependency audits and production packaging. Deploy the tested tree once for this remaining batch, then verify health/auth and the new Hostinger scan. Preserve manual deployment mode. Do not repeat the completed business-data reset or create production financial test entries.

## Resume

Resume from this checklist plus remaining-batch-release-checkpoint-20261208.md and hostinger-security-checkpoint-20261208.md in the chat workspace work directory. Check for active execution before starting a scheduled continuation. The time-bounded8 December follow-up expired and was deleted on9 December. No automatic continuation is currently configured; resume work only in an active authorized execution.

## Local shared-batch increment: workspace theme

The authenticated workspace now has an accessible light/dark toggle. A display-only /admin-scoped SameSite cookie preserves the preference; the server selects the initial theme, avoiding a light-to-dark hydration flash. The dark palette is scoped to the CRM workspace, including shared form/table/sidebar surfaces, focus colors and customer-safe print variables. Public website and authentication data are unaffected. The existing language/profile/access mapping and other visual comparisons remain open.

Verification: website TypeScript and changed-file ESLint passed; complete Next production build and Hostinger packaging passed. A disposable authenticated browser journey verified dark palette and pressed state, reload persistence, return to light, and390px viewport with375px document width. Screenshot inspected. Temporary viewport/tab and synthetic app/database were closed. No production mutation, migration or deployment was made. This theme change stays in the shared remaining batch.

## Shared-batch increment: internal report PDFs — 13 December checkpoint

All existing global accounting reports now have a shared internal PDF export, retaining their existing Super Admin/report permission guard. The dedicated combined customer invoice statement remains unchanged. Print exports read the full filtered result, not just the current pagination. They reject more than250 rows, excessive width/text, unsupported values and incomplete results before opening PDF output. Decimal strings, dates, zero values, nullable fields and report accounting basis are preserved. Balance-sheet reconciliation warnings remain visible. Internal report headers replace customer price labels and acknowledgement lines; no new posting, totals or currency calculations are introduced.

Earlier local verification on9 December passed213 backend tests plus8 report-release tests, API build/lint, website type/lint/build and Hostinger packaging. The report-release suite is now included in the default backend test script so CI runs it too. Four-page synthetic output and an empty report were rendered and inspected; all7 records/final fields appeared exactly once with90071992547409.91 preserved. A real disposable Super Admin browser ran voucher activity and downloaded a correct one-page internal PDF; test tab/app/database were closed. No production mutation, migration or deployment.

Fresh13 December API build and lint pass. Fresh tests cannot launch esbuild: Windows Code Integrity events3077/3033 explicitly block its binary. Git HTTPS also fails because Application Control blocks libcurl-4.dll. No OS policy, signing requirement or protection was changed. Approved connected GitHub tools are used for remote review/CI rather than changing local policy. Fresh remote CI is required before treating this tree as validated; older test evidence is historical.

## Company profile editor — shared continuation, 13 December

The preceding theme/report batch is now released as production merge1c7f0cd9a403846fe6a569c1955eb313063b4b33; its two CI runs passed and the post-release Hostinger scan is clear. Their earlier local-only/draft descriptions are historical.

The new company-profile page maps existing contact/address, NTN/STRN, IATA and document text fields. Viewing/editing requires settings.manage (or Super Admin). New typed profile routes project only these fields, reject changes to financial configuration, use a mandatory current version and a serializable conditional update, and write before/after audit evidence inside the same transaction. Stale/concurrent saves conflict; no-op saves do not create duplicate audit events. Missing or multiple company settings fail explicitly. The browser editor retains unsaved input on errors and provides explicit reload. No schema changes, provider claims, financial conversion rules, bank updates or company-row creation are introduced by the editor. Existing general settings API remains separate.

API/website TypeScript and lint pass. Production website build is in progress; new unit and dedicated disposable PostgreSQL acceptance cover validation, projection, permissions, concurrent saves, stale versions, no-op, protected configuration preservation and rollback on audit failure. Windows Application Control still blocks the local esbuild test runtime; fresh approved GitHub CI will validate the exact source. Browser acceptance is pending. This does not close the remaining reference-only secondary email/license, logo/stamp/banner/show-option or language/profile-layout gaps. No production company profile was modified.

## Final shared batch — 13 December continuation

The company profile release is now live as merge1aa517b18bcb4cabe78886ee3d98dc02980832b8. Its two21-step CI runs, pinned deployment checks, anonymous authorization probes and fresh Hostinger vulnerability scan passed. Authenticated live form/save acceptance was not established; no company profile values were changed. Earlier local-only descriptions are historical.

The current shared branch is `redesign/remaining-assan-final-20261213`, draft PR65. No intermediate release is planned. A new general invoice mode shares exact integer currency conversion between browser and API, preserves independent buying/selling quotation currencies and ROE, and posts validated PKR totals in the existing transaction. Customer PDFs hide buying quotation and hide all quotation prices in excluded-price mode. Its exact source tree611159ae9bcda66e7d85436b73a577c77664e6b5 passed the full21-step CI run49103185156, including isolated PostgreSQL concurrency/rollback/receipt and PDF redaction cases. Its additive migration has not been applied in production. The fresh evidence document records deliberate half-up rounding differences and newly observed foreign-account destinations beyond the old59-screen inventory.

Recovery reporting now reuses the combined-invoice ledger query: positive linked-source balances as of the selected UTC end day, with optional customer selection and days since first posted sale. Age bands are0–30,31–60,61–90 and91+. These are invoice ages, not contractual overdue days. Allocated credits can include refunds/reversals and are not labelled as cash received. Invoices first sold before the selected start date and unallocated credits are excluded explicitly. CSV, internal PDF, pagination and Super Admin report permissions use the existing report infrastructure. New database acceptance checks historical cutoff, future credits, exact large amounts, age boundaries, customer isolation and no writes. Verification of this additional increment is pending.

Recovery reporting now passed the full exact-tree CI run49103691548 (tree dc2c07b7993c853a66159ee459bd914c8a2a6ce4). The current additional increment records the observed GDS and sector-type choices in version2 ticket route snapshots, preserving version1 flights and missing historical values. It adds a first-sale-date GDS source report with current status and original source currency; no BSP settlement is inferred. New unit/database acceptance is pending. Fresh ticket evidence records separately observed fee arithmetic and the misleading PKR labels on adjustments that are actually converted by ROE.

All nine areas remain open until their remaining acceptance is established. General-invoice quotation conversion does not imply foreign ledgers, conversion in other modules, fee/commission equivalence or provider settlement. Recovery/GDS source reporting does not establish consultant/commission or BSP settlement mappings or exact reference results. No new production posting, reset, migration or deployment has occurred in this batch.
