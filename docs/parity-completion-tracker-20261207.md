# Remaining parity delivery tracker — 7 December 2026

Owner instruction: complete all nine remaining work areas and deploy the completed result. No additional general approval is required. The earlier business-data reset is complete and must not be repeated. Do not mistake a successfully deployed increment for completion of this tracker.

Latest owner direction: collect the remaining work on one shared branch and verify it together before one deployment. Do not publish intermediate pieces of this remaining batch. The group-seat, voucher-activity and combined-invoice increments below have already been released; their older local/pending notes are historical.

Baseline: production merge `60967a7a577290aed854d86d5901558107ce865c`; the reference inventory contains 59 observed destinations. The historical matrix in `module-parity-review-20261128.md` is superseded by its appended delivery notes. Reference write semantics, provider settlement and private source/schema were not recovered.

| Work area | Existing baseline | Remaining acceptance |
|---|---|---|
| Group seats | Released hold/confirm/release, availability and branch-scoped history; desktop/mobile acceptance | Exact reference/print comparison and group pricing/issuance; provider confirmation remains separate |
| Combined package | Atomic component pricing/service and editor; local ticket-flight controls and customer component PDF | Complete booking links and reference comparison; browser acceptance and release of local changes |
| Consolidated invoice | Released customer/date-range combined invoice statement, CSV and full-result PDF | Exact reference comparison and batch receipt distribution; the combined statement itself makes no financial write |
| Currencies and commercial metadata | Exact PKR final prices; local consultant/Shirka/manual references | Persisted dual-currency rates/ROE, explicitly defined conversion/rounding/commission rules and release of local references |
| Hotel | Multiple stays/suppliers, per-night room prices; local meal/view, guest counts, cancellation deadline and PDF | Mixed-customer handling, reference status/metadata comparison and release of local changes |
| Visa | Multi-passenger PKR financial invoice; local commercial references | Per-passenger parties and separately verified application-status linkage; release of local references; no assertion of visa issuance |
| Transport | Atomic multi-trip invoice, per-trip parties/receipts/PDF; local shared metadata and flight rows | Currencies, group cancellation and aggregate receipt allocation; complete reference comparison and release of local changes; provider confirmation remains separate |
| Reports | Ledgers, trial balances, balance sheet, daily cash/bank, monthly P/L, airline ledger and scheduled services | Recovery/ageing definitions, consultant/commission, GDS/BSP provider source mapping, daily-sale reconciliation, nearby filters and activity acceptance |
| Setup and visual/print matching | Existing login, roles, branches, settings and accounting shell; local Consultant/Shirka maintenance | Profile/language/theme, field-level access mapping, all-screen desktop/mobile/print/empty/error acceptance and release of local maintenance |

## Local increment: voucher activity

Added to the existing globally protected report catalogue with date range, pagination and safe CSV. One row represents one posted/reversed journal by UTC accounting date, including manual/service activity. Gross debit/credit and difference are exact Decimal values; drafts are excluded and malformed/empty posted journals remain visible for reconciliation. This is not a sales total or one-row-per-booking report, and does not claim reference dashboard equivalence.

Disposable PostgreSQL17 acceptance passed: first/last-day boundaries, drafts and adjacent-window exclusion, reversed journals, exact large amounts, multi-line aggregation, malformed/empty journals, pagination, CSV formula escaping, invalid ranges and unchanged record counts. The test is added to the existing CI PostgreSQL acceptance step. Backend build and all 196 backend tests, website lint/type check passed. Backend lint, all 19 staff tests, the Next production build and Hostinger packaging also passed. Browser acceptance and exact-commit CI have not run for this increment. No migration, production financial test, data deletion or deployment was performed for this increment.

## Completion gate

All nine rows remain open until their workflows and reference comparison are demonstrated. Missing provider/financial rules must stay explicit rather than being invented from labels. Final deployment requires exact-commit CI, reviewed migration checks when applicable, browser/PDF acceptance, existing access controls and live health checks. This document is a tracker, not a claim that work continues after the active execution ends.

## Shared remaining batch: local commercial references and hotel details

Branch `redesign/remaining-parity-batch` has nullable hotel meal/view, per-room adult/child composition and UTC cancellation-deadline fields. They describe the recorded stay and do not trigger cancellation or supplier confirmation. Existing unknown values remain unknown. Typed hotel invoice stays cannot be replaced through generic reservation editing.

Separate Consultant and Shirka setup masters have audited Super Admin maintenance. Invoice creators can search only active master IDs/names, without contact details. Ticket, hotel, transport, package, general and visa forms share optional manual voucher number/consultant/Shirka fields. Typed posting transactions store reference snapshots atomically; a guarded read endpoint checks the authoritative parent, branch, linked people and creator/view permissions. No commission, conversion or new receipt semantics are inferred.

Local verification: 203 backend tests; API build, website TypeScript and both lint checks passed. Disposable PostgreSQL17 acceptance passed 21 checks including hotel operations, private master setup, transactional reference rollback/retry, immutable name snapshots and ticket/hotel/transport/package context persistence. Visa-context verification, the production website build, Hostinger packaging and all 19 staff tests also passed. Browser acceptance saved synthetic ticket and hotel invoices with commercial references and hotel details, and verified the 390px ticket layout without horizontal overflow. Migrations `20261207100000_hotel_stay_details`, `20261207110000_consultant_shirka_setup` and `20261207120000_invoice_commercial_context` are local only. Full all-screen browser/print acceptance, the rest of the nine work areas and final release remain open. No production deletion or deployment occurred in this batch.

## Shared remaining batch: transport flight itinerary

Transport trips accept optional 1–20 chronological flight rows using the same timezone/calendar/route validator as ticket itineraries. The form has add/remove controls and isolated trip field names. An additive nullable `TransportBooking.flightItinerary` column preserves unknown legacy values. Omitted itineraries do not alter historical retry fingerprints; changed flight details conflict on the original retry key. This records a stated itinerary and does not book or verify flights or change trip prices.

Transport booking, voucher and grouped invoice PDFs use the shared flight renderer in both price modes. Malformed versioned data fails before PDF headers. Local verification passed 204 backend tests, 20 staff tests, 21 disposable PostgreSQL checks, both lint/type builds and website build/Hostinger packaging. PostgreSQL covered persistence, unchanged amounts, retry conflicts, legacy null and invalid JSON guard. Browser acceptance saved a synthetic flight-bearing trip and opened its one-page PDF; PDF text confirmed flight/route/selling price and excluded supplier buying price. Migration `20261207130000_transport_flight_itinerary` remains local only. No intermediate deployment was made.

## Shared remaining batch: package component print

Ticket components use the shared add/remove flight controls and form serializer. Saved packages link to included/excluded-price PDFs. The existing authorized booking PDF validates the stored posting snapshot, checks its exact total against the booking and prints the voucher date, all component types/descriptions/quantities and ticket flights. Only customer selling values are projected; supplier IDs, buying, cost and profit remain absent. This is a financial voucher, not supplier reservation or visa confirmation. Legacy bookings without component snapshots retain their existing output; malformed versioned snapshots fail before PDF headers.

Corrected commercial-reference read permission for packages to `umrah.view`; a generic `booking.view` grant is insufficient. Local 206 backend tests, both lint/type checks and 21 synthetic PostgreSQL checks passed, including view-only package reads and denied unrelated grants. A 100-component PDF stress check verified every component once in included/excluded modes, no buying/supplier leakage and exact selling totals. All 44 rendered pages were inspected via contact sheets (24 included, 20 excluded). Website build and Hostinger packaging passed. Browser acceptance saved visa/ticket/hotel/transport components together with a ticket flight; the downloaded two-page PDF retained all four components, flight and exact 1.21 selling total, with buying hidden. The 390px viewport had a 375px document width. Temporary browser tab and synthetic app/database were closed. No new migration or deployment.
