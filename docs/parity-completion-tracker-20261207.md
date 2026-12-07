# Remaining parity delivery tracker — 7 December 2026

Owner instruction: complete all nine remaining work areas and deploy the completed result. No additional general approval is required. The earlier business-data reset is complete and must not be repeated. Do not mistake a successfully deployed increment for completion of this tracker.

Baseline: production merge `2617ef6c4bb26f474d902faf55037a61be3b894d`; the reference inventory contains 59 observed destinations. The historical matrix in `module-parity-review-20261128.md` is superseded by its appended delivery notes. Reference write semantics, provider settlement and private source/schema were not recovered.

| Work area | Existing baseline | Remaining acceptance |
|---|---|---|
| Group seats | Ticket/PNR grouping and flight rows; tested local hold/confirm/release, availability and branch-scoped history, desktop/mobile browser acceptance | Exact reference/print comparison, migration review and release of the new inventory workflow; ticket issuance and provider confirmation remain separate |
| Combined package | Atomic component pricing/service and basic editor | Complete component editing, booking links, browser and customer-print acceptance |
| Consolidated invoice | Individual invoices/receipts; locally tested customer/date-range combined invoice statement, CSV and full-result PDF | CI/release, exact reference comparison and batch receipt distribution; the combined statement itself makes no financial write |
| Currencies and commercial metadata | Exact PKR final prices | Persisted dual-currency rates/ROE, consultant/Shirka/manual numbering, explicitly defined conversion/rounding/commission rules |
| Hotel | Multiple stays/suppliers, per-night room prices | Mixed-customer handling, meal/view, adults/children, cancellation deadline, reference status/metadata and print comparison |
| Visa | Multi-passenger PKR financial invoice | Per-passenger parties, commercial metadata and separately verified application-status linkage; no assertion of visa issuance |
| Transport | Atomic multi-trip invoice, per-trip parties/receipts/PDF | Flight rows, currencies/metadata, group cancellation and aggregate receipt allocation; provider confirmation remains separate |
| Reports | Ledgers, trial balances, balance sheet, daily cash/bank, monthly P/L, airline ledger and scheduled services | Recovery/ageing definitions, consultant/commission, GDS/BSP provider source mapping, daily-sale reconciliation, nearby filters and activity acceptance |
| Setup and visual/print matching | Existing login, roles, branches, settings and accounting shell | Consultant/Shirka maintenance, profile/language/theme, field-level access mapping and all-screen desktop/mobile/print/empty/error acceptance |

## Local increment: voucher activity

Added to the existing globally protected report catalogue with date range, pagination and safe CSV. One row represents one posted/reversed journal by UTC accounting date, including manual/service activity. Gross debit/credit and difference are exact Decimal values; drafts are excluded and malformed/empty posted journals remain visible for reconciliation. This is not a sales total or one-row-per-booking report, and does not claim reference dashboard equivalence.

Disposable PostgreSQL17 acceptance passed: first/last-day boundaries, drafts and adjacent-window exclusion, reversed journals, exact large amounts, multi-line aggregation, malformed/empty journals, pagination, CSV formula escaping, invalid ranges and unchanged record counts. The test is added to the existing CI PostgreSQL acceptance step. Backend build and all 196 backend tests, website lint/type check passed. Backend lint, all 19 staff tests, the Next production build and Hostinger packaging also passed. Browser acceptance and exact-commit CI have not run for this increment. No migration, production financial test, data deletion or deployment was performed for this increment.

## Completion gate

All nine rows remain open until their workflows and reference comparison are demonstrated. Missing provider/financial rules must stay explicit rather than being invented from labels. Final deployment requires exact-commit CI, reviewed migration checks when applicable, browser/PDF acceptance, existing access controls and live health checks. This document is a tracker, not a claim that work continues after the active execution ends.
