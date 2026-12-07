# Remaining module parity review — 28 November 2026

Reviewed deployed source: `1eb8d50b4d2c39a203105e816136feff055dc193` (cash voucher release). This is an independent implementation, not the reference application's private source or database. No percentage or full-parity claim is justified.

## Evidence and limits

The initial inspection encountered an expired reference session. After the owner signed in again, 59 authenticated destination pages were inspected: 13 entry forms, 19 reports, and 27 list/setup pages. Their static labels, field names/types, filter controls and available table headings are captured in `reference-module-fields-20261128.json`. Input values, option/record contents, customer data and credentials are excluded. Pages without generated report tables were inspected only in their initial filter state; this does not establish their result columns. The reference dashboard and cash form were also inspected separately.

Client-side Add Ticket, Add Hotel, Add Visa and Add Transport each increased the relevant row count from one to two. Evidence is in `reference-row-controls-20261128.json`. No form was submitted, deleted or edited on the server. No original source/schema, financial formulas, postings, refund rules, print output or successful write behavior was recovered or verified. Current CRM code inspection does not substitute for fresh cross-application browser acceptance. Earlier synthetic/CI evidence is historical evidence, not newly rerun for this read-only review. The fresh reference ticket screenshot was at a narrow browser viewport, not a desktop pixel-parity test.

## Entry, service and setup comparison

Reference Add/View destinations are included under their module family below. “Partial” means an implementation exists, not that financial semantics or layout match.

| Reference module / screens | Current CRM evidence | Confirmed difference / remaining acceptance |
|---|---|---|
| Home / overview | `src/app/admin/(workspace)/page.tsx`, `AccountingBalances.tsx`, daily operations | Existing actual ledger/counter cards; reference has voucher lookup, today's activity and upcoming tables not reproduced fully. Fresh side-by-side visual comparison pending. |
| Accounts / head-wise accounts | customer/supplier/agent resources; `accounting-workspace.ts` | Separate resources exist; reference unified account/head-wise navigation and statements not reproduced. |
| Chart of accounts | `resources/resource-contract.ts`, generic management workspace | Hierarchical/posting/currency fields exist; reference tree, head operations and layout unverified. |
| Entry Voucher / all vouchers | `JournalVoucher.tsx`, `finance/manual-vouchers.ts` | Balanced multi-line manual journals exist; unified reference entry-voucher types and listing equivalence unverified. |
| Journal Voucher / all JVs | same journal editor and journal records | Posting/reversal and durable retries exist. Compact table layout, voucher-type filtering and print parity incomplete. |
| Cash Voucher / all CVs | cash page, shared journal component, `postCashVoucher` | Payment/receipt rows and per-row cash legs implemented; cards differ from reference table; net cash movement is not a dated opening/closing balance. Cash-specific filtered history missing. |
| Bank entry / bank flows | bank accounts, BANK receipt/payment methods, finance cash-flow API | No dedicated bank-voucher editor equivalent to reference entry flows. BANK method does not imply bank-provider integration or transfer. |
| General invoice / all invoices | `ServiceInvoices.tsx`, `finance/service-vouchers.ts`, PDF service invoice | Quantity buying/selling/supplier/receipt flow exists. Reference general/quick invoice distinction and exact list/print appearance unverified. |
| Quick invoice / all quick invoices | same general/quick editor | Separate reference quick-entry workflow not reproduced independently. |
| Ticket invoice / all T.Invoices | generic ticket issue workflow and issued ticket records | Separate ticket-invoice form equivalent not established. |
| Full ticket / all full tickets | `staff-workflows.ts` tickets, `workflows.controller.ts` | Single ticket/passenger, independent buying/selling, cabin/baggage/arrival exist. Multi-passenger voucher and flight-segment table missing from active editor. |
| Refunded ticket / all refunds | existing refund controller, ticket-refund records | Exact/idempotent refund behavior tested historically. Reference refund presentation/formulas unverified; do not copy fees without approved rules. |
| Hotel invoice / new and OLD lists | hotel-reservation workflows, bookings/vouchers, hotel PDF | Single-stay/room/guest workflow exists; reference multi-row hotel invoice and legacy-list equivalence unverified. |
| Visa invoice / new and OLD lists | generic visa-application resource and application PDF | Current active form is an application record, without invoice buying/selling/paid fields. Application PDF explicitly is not a visa. A financial visa invoice editor remains a gap. |
| Transport invoice / all | transport creation workflow and voucher PDF | Pickup/drop-off/date/pax/buying/selling/paid exist; repeated supplier/customer invoice rows and reference table/print parity unverified. |
| Quotation / add/all | quotation create/item/send workflows | Item-by-item quotation flow exists. Reference one-page service quotation layout and multi-service comparison unverified. |
| Package Entry / all PVs | Umrah booking workflow and package catalogue | Package selection and aggregate booking amounts exist. No unified active editor assembling visa+flight+hotel+transport component rows with reference-like totals. |
| Multi Invoice | individual service invoices/PDFs | No dedicated customer/date-range consolidated multi-invoice page established in current custom workspace. |
| Group Tickets: add group / view-booking / all bookings | TicketGroup resource (total/reserved seats), PNR resources | PNR grouping is not seat inventory. TicketGroup metadata exists; dedicated reference-style booking/allocation/release journey absent from active workflow catalogue. Umrah-group allocation is a different entity. |
| Create user / all users | guarded user resources and existing role/branch model | Existing create/edit flows and distinct sign-in portals; reference per-module permission editor parity unverified. |
| Consultant | agents/users/commission resources | No dedicated consultant maintenance/report module in active accounting profile. Do not relabel staff as consultants without mapping. |
| Shirka | supplier/agent records | No separately mapped Shirka module or approved field semantics established. |
| Company profile | company settings/backend and document branding | Reference profile editor/layout parity not established. |
| Add bank | bank-account resources | Maintenance exists; bank-specific fields/layout and opening-balance posting equivalence unverified. |
| Add airline | airline resources | Basic name/code/status maintenance exists; extra reference fields unverified. |
| Change password | staff auth/recovery flows | Recovery exists; a directly equivalent signed-in change-password screen is not established by this review. |
| Language and theme | reference exposes EN/Urdu/Arabic and light/dark controls | CRM active workspace does not establish equivalent language/theme switching. |

## Report-by-report comparison

Sources: `backend/apps/api/src/reports/reports.service.ts` (19 catalogue entries), `reports/misc.controller.ts`, `finance/finance.controller.ts`, `finance/accounting.service.ts`, `src/components/admin/AccountingReports.tsx`. Finance API availability is not UI parity.

| Reference report | Current equivalent / gap |
|---|---|
| Full trial balance | Report catalogue and finance API available; shared table/CSV UI. Print and reference grouping/layout unverified. |
| Head-wise trial balance | No dedicated head-wise report page/filter in custom report workspace. |
| Period-wise trial balance | Current UI offers a cutoff; no dedicated period movement/opening/closing trial-balance screen. |
| Balance sheet | Guarded finance API exists; absent from the 19-item report UI catalogue. |
| Daily cash flow | Guarded cash-flow API exists; no dedicated reference-style daily cash page. |
| Daily bank flow | No dedicated bank-flow report page established. |
| Monthly profit and loss | Profit/loss catalogue/API exists with date range; monthly presentation/print equivalence unverified. |
| Recovery report | Current receivables and summary exist; ageing/due-date recovery workflow not equivalent. |
| Daily sales statement | Daily-sale report exists; reference filters/columns and posted-vs-source reconciliation require comparison. |
| Today activities | Daily service counters exist; consolidated voucher activity table missing. |
| Consultant report | Not in active report catalogue. |
| Sale report | Daily-sale exists; full reference sale dimensions unverified. |
| BSP report | Not in active catalogue; provider data and settlement definitions unestablished. |
| Upcoming flights | Dashboard counts only today's issued ticket records; no reference-equivalent upcoming flight list in active reports UI. |
| Airline report | Not in active report catalogue. |
| GDS report | Not in active report catalogue; GDS/source data mapping required. |
| Nearby check-in | KSA/Makkah/Madinah check-in reports exist; dedicated upcoming/date-window UI and field equivalence unverified. |
| Nearby check-out | Similar existing checkout reports; reference nearby presentation unverified. |
| Nearby transport | Backend transport intimation exists; dedicated nearby transport report absent from active catalogue. |
| Account ledger / detailed ledger lookup | Customer/supplier/agent/general-ledger finance APIs exist; no equivalent unified account lookup + detailed ledger custom page. |

## Priorities

1. Field/filter/header inventory is now captured. Complete generated report results, print, empty/error states and desktop/mobile side-by-side checks. No reference transactions should be submitted; formulas remain unverified until agreed and tested with synthetic data.
2. Multi-ticket voucher and group-seat booking/allocation; separate them from PNR historical grouping.
3. Unified package component editor; dedicated hotel, visa and transport invoice editors over established transaction services.
4. Cash opening/closing and filtered history, bank/expense voucher screens, customer-ledger and consolidated invoices.
5. Report catalogue gaps, consultant/GDS/BSP source mapping, setup/profile/language/theme and print/mobile/keyboard comparison.

No code, production data or deployment was changed by this audit. No tests were added/run for this documentation-only review. Successful releases do not prove all-module parity.

## Fresh authenticated findings

The inventory supersedes the earlier session-expiry limitation and “reference fields unverified” statements above. Functional write/financial equivalence and pixel-level layout remain unverified.

| Area | Newly observed reference details | Difference confirmed against current code |
|---|---|---|
| Unified entry voucher | Journal, bank payment/receipt, cash receipt/payment and expense selectors; manual voucher number; top account; row totals/difference | Current journal and cash screens are separate; unified type switching/manual numbering and bank/expense presentation absent. |
| General invoice | Consultant, manual number, supplier/customer descriptions and phone; independent buying/selling currencies and ROE; receiving rows | Current shared quantity invoice is PKR-based, with no consultant/manual number, dual-currency/ROE or equivalent receiving grid. |
| Quick invoice | Supplier/customer plus repeated quantity, buy/sell rate, per-row profit and receiving accounts | Current quantity editor approximates core data; separate reference layout and per-row displayed totals/profit remain gaps. |
| Ticket invoice | Repeated travel date/PNR/ticket/passport/sector plus separate buying/selling and receiving rows | Current active ticket issue form is a single ticket. |
| Full ticket | Repeated supplier/customer/passenger rows; dates/PNR/GDS; named tax buckets; commissions/WHT/PSF percent and amount pairs; dual currency/ROE; repeated flight legs | Core single-ticket UI omits these repeated grids and detailed charge fields. Their calculation meaning/rounding must not be inferred from labels. |
| Hotel invoice | Repeated customer/supplier/Shirka, room/meal/view, nights, adults/children, confirmation, per-night buy/sell, dual ROE; cancellation deadline/payment status | Existing hotel reservation uses whole-stay prices per room; this is a different pricing basis and cannot be relabeled per-night without conversion tests. |
| Visa invoice | Repeated customer/supplier/Shirka, traveler/passport/visa/status/dates and independent buy/sell/ROE; dated receiving rows | Existing application maintenance/PDF is not this financial invoice editor. |
| Transport invoice | Repeated customer/supplier, date/time, registration/capacity/driver, route and buy/sell/ROE plus flight rows | Current active workflow captures one trip and aggregate totals; no equivalent combined transport/flight row editor. |
| Quotation | Validity/travel dates, title/destination/type, contact/address, repeated service/pax/unit amount, GST and totals | Current quotation create/add-item flow lacks the equivalent complete one-page form. No GST policy inferred. |
| Package | Customer/consultant/commission plus repeated visa, ticket, hotel, transport and flight components | Existing Umrah booking/catalogue does not provide a matching combined component editor. |
| Multi invoice | Customer and from/to date filters | Dedicated consolidated invoice view missing. |
| Group inventory | Supplier, sector/category/name/PNR/seats, repeated flight legs, adult/child/infant buying and selling rates | Existing TicketGroup metadata omits this full inventory/rate/flight editor and booking screen. |
| Consultant/Shirka | Consultant contact + sale percentage; Shirka type/contact | Separate active modules/mappings absent. Commission and type semantics still need defined mapping. |
| Profile/airline | NTN/license/VAT, logo/stamp/banner and display toggles; airline shortcode, numeric code and logo | Current setup/resources do not establish equivalent field coverage or branding controls. |
| User permissions | Add/view vs edit permissions per voucher, buying visibility, receiving edits, date edits and voiding | Existing role/branch model is different; no grant/removal is justified merely to copy checkbox appearance. |

Fresh report filters additionally confirm: head-wise trial balance has account head; period trial balance has from/to; monthly P/L uses months; recovery lists received/remaining/pending-since; consultant includes commission; airline and GDS reports include buying/selling/profit; nearby stays include supplier/confirmation/meal/nights. Current report UI lacks these complete combinations. Existing finance APIs for balance sheet/general ledger/cash flow remain backend capabilities, not equivalent screens.

### Audit delivery

Documentation only. No application change, new deployment, financial write, deletion or schema change. Initial documentation head `e1ba815` and this follow-up must be distinguished from the previously deployed application. Check exact remote CI before describing this review PR's checks as passed.

## Subsequent integrated implementation — local, not deployed

This section describes development after the documentation-only audit above. It does not supersede the reference inspection limits or claim full parity.

- Shared frontend money helpers and voucher-page authorization replace duplicated code. The legacy single-ticket issuance route delegates to a shared transaction service.
- A new multi-ticket editor/API supports one unpaid PKR voucher containing distinct tickets and optional itinerary legs. Durable parent grouping, branch/linked-owner checks, atomic journals, concurrency-safe retries and read-only group history are implemented locally. Its additive EntryVoucher migration has only run on disposable databases. Multi-ticket browser acceptance and rendered PDF comparison remain pending.
- History responses redact internal fingerprints; generic update/delete cannot change voucher groups. Targeted database assertions cover these properties.
- A reproduced Umrah precision defect converted exact decimal amounts through Number before persistence and ledger posting. For example, `900719925474099.99` became `900719925474100.00`. Booking totals now retain Decimal values through storage, immutable-edit checks and posting. Existing net/profit formulas and the existing 50-paisa overpayment tolerance are preserved. Invalid scale, magnitude and overflow are rejected rather than rounded silently. No tax, currency or commission policy was introduced.

Newly executed checks for this integrated working tree: all 184 backend tests passed; website and backend type checks passed; changed Umrah-file lint completed without errors (the root ESLint Next pages-directory warning remains); git diff --check passed. A fresh disposable PostgreSQL 17 run applied the local migrations and passed all 10 checks, including exact large-value Umrah persistence and balanced journals, notes-only edits and posted-money immutability, legacy ticket settlement/refunds/PDF responses, and multi-ticket concurrency/privacy/rollback. This is not the complete final release verification: full audits, final builds/packaging, consolidated HTTP/SMTP and browser acceptance and exact-commit remote CI must still run before release.

No new production deployment, production migration, financial test entry or deletion was performed for this batch. Package components, seat inventory, other invoice editors and the remaining report/setup/visual gaps above are still incomplete.

Subsequent verification in the same local batch: both full npm audits including development dependencies at moderate threshold returned zero vulnerabilities; complete website/backend lint and the combined production build/Hostinger packaging passed. The standalone packaging regression also passed. A synthetic operator used the built application in a real browser to issue one voucher containing two tickets, one with a flight leg. Displayed totals were selling 150.45, buying 80.10 and difference 70.35; the application confirmed two tickets under one friendly voucher number. The saved parent history opened without fingerprint, edit or delete controls. Ticket row addition/removal and absence of document horizontal overflow at a 1280px viewport were verified. The disposable browser application/database were stopped afterwards. This does not establish mobile acceptance, actual itinerary PDF visual comparison, all-module acceptance or remote CI for the uncommitted tree.

### Later local package work — further expansion paused by owner

Package input validation, a scoped/idempotent backend route and an initial component editor were added locally. Separate nullable snapshot/hash columns are in a second unapplied additive migration. A disposable PostgreSQL run passed all 11 checks including multi-supplier package cost legs, four concurrent retries yielding one package, branch denial and complete audit-failure rollback. Package creation uses one parent sale/cost pair and does not create duplicate ticket/hotel sales or invent supplier confirmation. Package date is financial metadata, not an invented departure date. The customer booking projection still selects an explicit safe field list; internal submission hashes are redacted from generic resource responses and query filters. Website/backend type checks and changed-file lint passed. The earlier complete production build predates these package changes; package browser/PDF and final complete release checks are pending. The owner subsequently prioritized business-data cleanup and reference-module replacement over further package expansion. These local changes are retained, not deployed.

### Owner-authorized production business reset — 28 November 2026

The owner explicitly repeated the instruction to delete old CRM business data and had waived a new backup. After checking the production binding, 20 completed migrations, exact per-table counts/fingerprints and foreign-key boundaries, the reset was rehearsed against disposable PostgreSQL with unchanged protected users and a successful rollback. The production reset then completed in one transaction with bounded lock/statement timeouts, an explicit 67-table list, no CASCADE, no identity restart, before-state fingerprint guards and protected-table verification. It removed 336 business rows, including 268 legacy package catalogue rows, 13 hotels, 34 historical PNR groups, one issued ticket, one receipt, three journals/six journal lines and associated customer/supplier/passenger/lead records. No new backup was created, as instructed.

Fresh post-reset queries verified all 67 targeted tables contain zero rows. Two staff users, 28 role grants, one customer login, 20 chart accounts and all 20 completed migrations remain. Staff identities, password hashes, roles, branches, company settings, numbering, master lookups, CMS and security audit history were preserved. The customer login's obsolete CRM-customer link was cleared without changing its authentication data. A reset audit record was written. Storage/document metadata were empty before reset; no storage object was deleted. This is a business-record reset, not a claim that security logs or authentication records were erased.

After reset the live homepage, health/database and both customer recovery pages returned 200; anonymous audit access returned 401. No new application revision or schema migration was deployed for the reset. Earlier statements above that no production deletion occurred describe the earlier development checks and are superseded by this explicitly authorized operation.

### Later local bank and scheduled-report increment

A dedicated bank-voucher page/API now shares the existing journal/cash editor, exact amounts, protected posting service and actor-scoped retry recovery. It posts gross payment/receipt legs against bank control account 1200, without using cash account 1100. The class-level global-finance guard remains; this is a ledger-entry editor, not a bank transfer or booking settlement. A unit regression and disposable PostgreSQL assertions cover gross legs, concurrent retries, payload conflicts and inactive-bank rejection with recovery of an already committed submission.

The report catalogue now includes scheduled ticket departures and upcoming transport with explicit start/end dates. The former lists issued ticket records by departure time, rather than pretending to count distinct aircraft movements. The latter excludes cancelled trips. Both use inclusive UTC calendar windows implemented with an exclusive next-day boundary, bounded retrieval, existing pagination/CSV and the existing global report authorization. They introduce no sales, BSP, GDS or settlement rules. New assertions in the PostgreSQL voucher journey cover correct ticket times, empty adjacent-day results, required dates, the last millisecond of the selected transport day and cancellation exclusion.

The latest disposable PostgreSQL run passed all 12 top-level/subtest checks, including these assertions; both type checks and changed frontend lint passed. The previous combined production build predates the package/bank/report changes. Final complete tests/build/packaging/HTTP/SMTP, bank/report browser checks and remote CI are pending. These increments remain local/uncommitted; no production schema migration or application deployment followed the business reset.

### Local account/customer/supplier ledger workspace

Three ledger selections now use the existing reports table, pagination and CSV surface: chart account, customer and supplier. Each supports an explicit UTC date window, a carried opening, exact running debit-minus-credit balance and closing. Entries retain posted/reversed journals and omit drafts. Opening aggregation and entry reads share a repeatable-read transaction; row limits fail with a request to narrow dates. The class-level global report authorization is unchanged.

New disposable PostgreSQL assertions verify a 0.10 opening plus 0.20 movement produces 0.30 closing, excludes the next day and draft entry, retains opening on an empty movement window, and separates supplier costs of 0.20/0.30 and customer balances. The fresh integrated 12-check run passed, along with both type checks and changed-file lint. Earlier full backend testing passed 187 tests and complete website/backend lint before this ledger increment. Ledger browser/print comparison and the final complete release verification remain pending. This provides implemented ledger functionality, not full reference UI/print parity. No new deployment occurred.

## Fresh integrated verification — 2 December 2026

The branch and remote were rechecked; the production branch still points to `1eb8d50b4d2c39a203105e816136feff055dc193`. This is Git evidence, not a new Hostinger revision inspection. The previous build completed successfully; a new build was then produced after the fixes below.

Fresh full dependency audits initially flagged two vulnerable package entries in each lockfile, representing three distinct advisories: cross-spawn [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), and minimatch [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw)/[GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4). Both graphs reached cross-spawn 7.0.6 through ESLint 9.39.5; their typescript-eslint/typescript-estree path used the existing narrowly scoped minimatch 11.0.1 override. The override now pins compatible 11.0.8, and cross-spawn resolves to 7.1.2 within ESLint's existing ^7.0.6 range. Only these two package versions changed in each lockfile. No new override, advisory exception, forced major upgrade or dependency omission was added.

Both lockfiles were freshly installed (`npm ci --legacy-peer-deps` for the website, `npm ci` for the backend). Both subsequent `npm audit --include=dev --audit-level=moderate` commands returned zero vulnerabilities. Complete website/backend lint, 187 backend tests, 77 website/unit/security/packaging tests, the backend build, Next.js production build and Hostinger packaging passed. The extended disposable PostgreSQL 17 run passed all 39 checks plus the compiled-controller refund retry check; the full HTTP/SMTP journey passed authorization, receipts, service invoices, PDFs, customer isolation and password recovery. These are fresh results, not inferred from the November runs.

The first real browser ledger trace reproduced a date-filter submission defect: populated native date fields were omitted from the applied query. Submission now serializes the named date fields from FormData and retains their applied values. The same browser trace then returned opening 0.10, one movement 0.20 and closing 0.30; the CSV retained the selected date range and all three exact rows. Customer ledger closing 1.00 and supplier ledger closing -0.20 were also verified. A synthetic bank payment of 12.34 posted successfully, and new/add/remove controls worked without document horizontal overflow at the tested desktop viewport. The disposable application/database were stopped afterwards. No production entries, cleanup, migrations or deployment were performed on 2 December.

Remaining acceptance includes mobile/print comparison, package-editor browser/PDF acceptance (further expansion remains paused), group-seat booking and the other invoice/report/setup parity gaps in the matrix. This integrated increment is suitable for draft review, not a declaration that all modules match or that deployment is ready. Exact-commit CI still needs inspection after push.

### Head-wise and period trial balances — subsequent increment

The first integrated head `185446d56fb0edca7dee49386d85447dbe0b47ce` passed [Website and API CI](https://github.com/skybridgetravelprivate-max/zayan-ahmed-travels-website/actions/runs/46881597948) and was pushed in draft PR #53. The next increment adds head-wise and period trial balances to the same report screen, with an actual descendant-account selector rather than prefix matching. Period output carries opening, exact movement and closing, includes the selected UTC end day, retains posted/reversed entries and excludes drafts. Grouped queries share a repeatable-read snapshot; missing/cyclic heads fail before aggregation. The original trial-balance report retains its established cutoff behavior.

Two hierarchy regressions and the extended disposable PostgreSQL assertions passed. In the browser, the synthetic account displayed opening 0.10, period debit 0.25 and closing 0.35, including a 23:59:59.999 entry; the selected head returned only its descendant and closing 0.35. At a 390px viewport the report stayed within the document width and the table scrolled inside its container; the viewport was reset. Both type checks, changed-file lint, all 189 backend tests, backend/website production builds and Hostinger packaging passed. CI audit commands now explicitly include development dependencies at the unchanged moderate threshold. This increment needs exact-commit remote CI after push. Broader visual/print and module parity gaps remain; no production migration or application deployment was performed.

### Hotel supplier liabilities — 2 December follow-up

A real PostgreSQL regression reproduced a multi-supplier reservation defect: stay costs of 0.10 and 0.20 were posted as 0.30 against the first supplier. Creation now posts one balanced parent COST journal with separate supplier payable legs. An explicit stay supplier takes precedence, with the booking supplier used for unspecified stays; unassigned legacy costs remain unassigned. Room prices retain their existing whole-stay meaning. Posting uses the resolved booking branch and locks the selected suppliers while checking that they are active and undeleted.

Edits cannot redistribute already posted supplier liabilities while leaving the overall booking total unchanged. Nonfinancial edits remain available. Cancellation offsets every original supplier leg. The regression also verifies explicit/fallback supplier selection, inactive-supplier rejection and audit-failure rollback without partial bookings or journals. All 14 hotel PostgreSQL checks and 189 backend tests passed, and both full dependency audits returned zero vulnerabilities. Hotel operations are now included in CI. This is a financial prerequisite for the remaining hotel invoice work, not completion of its reference form, PDF or visual parity. No production data change, migration or deployment was performed.

### Multi-row PKR hotel invoice — subsequent increment

The preceding supplier fix `c6646ab6daae0a9a3036b3571791937ded4476ac` passed all 20 [CI steps](https://github.com/skybridgetravelprivate-max/zayan-ahmed-travels-website/actions/runs/46889187063). A dedicated `/admin/hotel-invoices` editor now supports one customer and 1–20 hotel stays (up to 100 rooms), separate suppliers, room types, occupancy, confirmations, UTC entry/check-in dates, nights and independent PKR buying/selling rates per room per night. The server explicitly converts those rates to the existing whole-stay room amounts; it does not reinterpret legacy prices. Check-out crosses leap days correctly. The selected entry date applies to both sale and cost journals. No supplier confirmation, tax, exchange-rate or settlement rule is invented.

Creation and recovery retain `hotel.booking` permission and branch/customer/hotel checks. Actor-scoped submission locks, deterministic booking identities and transactional audit proof serialize retries; changed submissions or orphaned evidence fail instead of duplicating the booking. Failure while recording the final submission proof rolls back rooms, booking and journals together. In disposable PostgreSQL four concurrent submissions produced one booking with two stays and three rooms, cost 0.80 and selling 1.80; both supplier credits were 0.40. Cross-actor recovery, foreign-branch submission, payload conflicts, missing-proof retries and final audit rollback were also checked. All 15 hotel PostgreSQL checks, 191 backend tests and 77 website/security/packaging tests passed, as did type checks, lint, backend/Next production builds and Hostinger packaging.

Browser acceptance saved the same two-stay/three-room example through the editor, reviewed the stored amounts and rendered both existing PDF modes: both stays/rooms were present, customer selling/paid/balance appeared only in the included mode, and supplier buying remained private. Add/remove controls were exercised. Native date/credential entry was used after DOM fill did not retain those fields reliably in the automation environment. A viewport override did not actually change the extension browser's 1280px viewport, so this increment does **not** claim mobile acceptance; the override was reset and the disposable app/database stopped.

Remaining hotel parity includes mixed customer rows, dual currency/ROE, consultant/manual voucher metadata, Shirka, meal/view, adult/child fields, cancellation deadline, reference payment-status flow, and exact reference visual/print comparison. The current editor records unpaid PKR reservations and uses the established separate receipt workflow. It is retained in the same draft PR, with no new migration for this hotel increment and no production write or deployment.

The multi-row editor commit `2f038230047d89848bff06e90e7147c3f592fd85` subsequently passed all 20 [CI steps](https://github.com/skybridgetravelprivate-max/zayan-ahmed-travels-website/actions/runs/46893469380). A follow-up PostgreSQL regression reproduced valid stays being rejected when entered out of date order. Reservation header dates now use the earliest check-in and latest check-out across all stays, preserving the entered row order and each room's own pricing nights. The amended 15-check hotel run and all 191 backend tests passed; the follow-up commit requires its own CI result.

### Financial position and daily cash/bank movements — following the 5 December release

The preceding integrated increment is deployed as merge `38e12757181448197b585c7a7672dc6d6981afc9` (PR53). Its exact tested tree and merge CI passed; the two reviewed additive migrations are applied, with 22 complete migrations. That release does not establish full reference parity.

The next increment adds balance sheet, daily cash flow and daily bank flow to the shared protected report/CSV workspace. These are ledger reports, not additional transactions. Balance sheet uses all posted/reversed account balances through the selected inclusive UTC end day, retaining historical archived accounts. Assets, liabilities and recorded equity are shown with the unclosed income-less-expenses balance separately; it creates no closing journal and assumes no fiscal-year closing policy. A difference row and reconciliation warning expose malformed/unbalanced imported history instead of making up an adjustment.

Daily cash/bank output covers the existing control accounts 1100/1200 and their actual descendants. It includes manual journals and reversals, shows exact opening, gross debit/credit and closing per UTC day, and carries balances over zero-movement days. Master-record opening fields that were never posted do not become ledger balances. The bank report is not a provider statement, bank integration or reconciliation. Windows are limited to 366 days; grouped queries share repeatable-read snapshots, with no per-account query loop and no schema migration.

Disposable PostgreSQL acceptance runs after the existing manual/bank voucher suite, covering exact cents, control-account separation/descendants, opening boundaries, end-of-day entries, unposted drafts, next-window exclusion, reversed originals plus offsets, archived history, zero-movement carry, CSV and read-only row counts. A deliberately one-sided synthetic legacy journal produces a nonzero difference and warning metadata. The existing 191 backend tests, both type checks and backend lint passed during this increment. Production build, shared browser acceptance and exact-commit CI remain to be recorded; no production financial write was made for these tests.

The final backend/Next production builds and Hostinger packaging passed, along with full website/backend lint and all 77 website/security/packaging tests. The revised PostgreSQL assertions passed after the existing manual voucher acceptance. In the isolated browser, cash showed opening 0.10, gross debit 0.31, credit 0.12 and closing 0.29, carried unchanged over the next zero-movement day. Bank movement remained separate (0.05 debit/0.02 credit), and the intentional malformed legacy entry on the next day appeared as 0.03 extra movement. Balance sheet displayed the corresponding 0.03 difference and its reconciliation warning. The filtered CSV downloaded successfully with a header and both daily rows. At an actual 390px in-app viewport the document stayed within its width; the override was reset and the synthetic application/database stopped. Full dependency audits and exact-head CI are being checked before release; no audit exception or threshold change is introduced.

The audit follow-up addressed the previously recorded low-severity development dependency [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w). The existing typescript-estree-scoped minimatch override moves from 11.0.8 to the documented patched 11.0.10, compatible with the existing Node20/22+ range. Exactly one package version changed in each lockfile. Both fully installed graphs subsequently returned zero vulnerabilities with development dependencies included at the unchanged moderate threshold. No new dependency, broad override, forced major upgrade or advisory exception was introduced. Full lint was rerun with the patched dependency; exact-head CI will rebuild from the final locks before deployment.


### 2026-12-05 visa financial invoice increment

- Added a typed VISA financial invoice using the shared invoice, exact-price, receipt and PDF services. GENERAL remains the default for all pre-existing invoices; one additive migration adds the kind and nullable passenger snapshot columns without reposting or deleting records. It also enables RLS and revokes PUBLIC/anon/authenticated/service_role Data API grants on the two invoice tables; the established direct PostgreSQL CRM access remains unchanged.
- One billing customer and supplier per invoice, up to 50 passenger lines, quantity one each. Required name/passport/country; optional father, phone, visa type/number and ordered travel/exit dates. PKR final buying/selling rates only; this flow does not create or validate an issued visa or mutate application records.
- Revenue posts to visa account 4500, with matching customer receivable, supplier payable and COGS. Existing review-required cash/bank receipts allocate to this invoice. Actor-scoped retry locks and audit proof prevent duplicate posting; incomplete orphan proofs/journals fail closed for both general and visa invoices.
- Separate visa/general history and recovery endpoints under existing Super Admin finance authorization. Customer PDF includes saved passenger details and selling prices in included mode, excludes prices in excluded mode, and never prints supplier cost.
- Local PostgreSQL 17: four concurrent equal submissions produce one invoice/two lines, exact journals balance, visa account used rather than general service revenue, receipt allocation succeeds, changed retries/foreign customer/audit failures refuse or roll back; legacy invoices retain GENERAL. Browser: two passengers, buying 0.34/selling 0.72, linked cash receipt, PDF link and separate history succeeded on synthetic data only.
- Remaining reference gaps: per-passenger suppliers/customers, Shirka/consultant, currencies/ROE, verified visa workflow/status and application linkage. Full Assan Accounts parity is not claimed. No production financial test entries or repeat data cleanup.


### 2026-12-05 grouped transport invoice increment

A dedicated TransportInvoice parent now groups up to 25 existing TransportBooking rows atomically, with each row's customer, explicit supplier, final PKR buying/selling prices, UTC trip date/time, pickup/drop-off/route, passenger count and optional vehicle/driver. Vehicle capacity and active master records are checked; vehicle/driver text is snapshotted. Revenue uses transport4400 and cost posts to each selected supplier's payable. Posting date is the invoice date; actual trip dates remain available to scheduled reports. Existing profit-like TransportBooking.net semantics are preserved; receipts allocate against sellingPrice, per trip, using the existing Super Admin review workflow.

Creator-scoped retry identities, advisory lock, parent fingerprint/audit proof and deterministic row IDs prevent duplicate/partial entry. Changed retries, orphan state, foreign customer/branch, excess capacity, inactive supplier and audit failure refuse or roll back. Read-only group history/recovery/detail APIs enforce transport permissions and branch/customer scope and omit internal fingerprints. The new invoice form supports add/remove trip, explicit review, recovery, history and shared invoice PDF; supplier buying is hidden from customer PDFs in both price modes. Vehicle selectors and relation labels use the registration plate rather than the internal database ID.

One additive migration creates the invoice parent, nullable supplier/group relations on existing trips, restrictive foreign keys and indexes; RLS+Data API grant revocation cover TransportInvoice, TransportBooking and TransportVoucher. Old records remain untouched. No new FX, settlement, provider-confirmation or cancellation rule is inferred.

Local PostgreSQL17 tests passed concurrency (four equal submissions produce one invoice/two trips), exact balanced journals, separate supplier0.12/0.22 payables, correct revenue0.72, invoice/trip date distinction, branch privacy, capacity/audit rollback, per-trip receipt allocation and active-account retry semantics. The actual migration was tested with legacy default Data API grants and removes them. Synthetic browser saved TRI-2026-000002 with two trips (buy0.34/sell0.72), reopened it from history and opened the grouped PDF; no document overflow at1280px. These are synthetic acceptance checks, not production financial postings.

Remaining transport parity: foreign currencies/ROE, flight rows, manual voucher/consultant/Shirka metadata, provider integration and full reference print/visual comparison. Group cancellation and aggregate receipt allocation are not introduced by this increment. Full system parity remains incomplete.


### 2026-12-06 monthly profit/loss increment

Added a dedicated monthly posted-ledger profit/loss report with complete UTC month selectors (1–24 months), per-account income/expense detail and separate monthly income, expense and net-result summaries, including zero-movement months. Credit-minus-debit revenue and debit-minus-credit expenses retain negative refunds and contra expenses. Archived accounts remain included under their current chart classification. Posted/reversed ledger entries, including any closing journals, are included as recorded; no fiscal closing policy or adjustment is inferred. No journal, migration, source invoice or receipt is written.

The report uses one bounded grouped SQL query over ledger lines/accounts, exact Decimal arithmetic, existing global report authorization, pagination and safe CSV export. Summary/detail amounts are not added together into a misleading generic sale total. Month inputs are converted to full UTC calendar boundaries, including leap years.

Focused PostgreSQL17 tests passed: first/last millisecond boundaries, prior/following-month and draft exclusion, originals marked REVERSED plus next-month offsets, negative revenue/expenses, archived account history, a zero-activity month, exact 90071992547409.91 amount, invalid/partial/overlong ranges, CSV and unchanged journal counts. Full reference visual/print equivalence and fiscal adjustments remain unverified.


### 2026-12-06 airline ledger summary increment

Added a read-only airline summary over actual posted/reversed ticket-linked revenue and expense journal lines, by UTC posting date (1–366 days). Current airline code/name and account classification identify each group; archived airlines/accounts and refunded tickets remain included through their recorded ledger activity. Counts are distinct tickets with income/expense activity, not flights, passengers, tickets issued, or receipts. Unassigned airlines are explicit. The report does not infer BSP/GDS/provider settlement, fare rules or unrecorded fees.

One bounded grouped SQL query avoids per-ticket lookups and preserves exact Decimal income, expense and net result. Non-ticket module links, missing source tickets, drafts, zero-value lines and receipt-only asset movements do not become reported income/expense. Existing global report authorization, pagination and safe CSV apply. No migration or financial write is needed.

PostgreSQL17 acceptance passed distinct-ticket counting across multiple journal lines, archived/refunded history, negative refunds/reversals, expense-only loss, unassigned airline bucket, posting-date endpoints, outside-window/draft/unrelated/orphan/receipt exclusion, exact90071992547409.91, CSV and unchanged journal counts. This is ledger attribution under current airline assignment; full reference visual/print equivalence and provider reconciliation remain unverified.

### 2026-12-07 voucher activity and group seat inventory increment

The shared protected report workspace now includes dated posted/reversed journal activity, exact gross debit/credit and differences, pagination and safe CSV. Drafts are excluded; malformed and empty posted journals are visible for reconciliation. Isolated browser acceptance displayed four synthetic rows, retained exact large amounts, downloaded five CSV lines and had no document overflow at1280px. This is accounting-date journal activity, not an inferred reference sales or booking count.

A dedicated group-seat workflow adds manual HELD/BOOKED/RELEASED inventory reservations for one branch/customer and explicit seat quantity. Group row locks serialize allocations and releases; deterministic actor-scoped submission identities and transactional audit evidence prevent duplicate holds. Confirmation retains the same reserved count, while release decrements it once. Legacy untracked reserved counters are retained. Closed groups cannot receive new holds; no automatic hold expiry, provider confirmation, ticket issuance or financial posting is inferred. Single-ticket entry rejects a group link rather than bypassing inventory allocation.

One additive migration introduces TicketSeatBooking with restrictive branch/customer/group/creator relations, positive quantity and status constraints, indexes, and a guard against negative/oversold future inventory writes. The inventory guard is NOT VALID to avoid rewriting or rejecting unrelated historical rows during installation; workflows reject invalid counters. RLS and Data API grant revocation cover both the new booking table and TicketGroup. Existing CRM direct PostgreSQL authorization remains in force.

Disposable PostgreSQL17 acceptance passed equal-request concurrency, competing capacity requests, repeated confirmation/release, legacy counter preservation, cross-branch/customer denial, private fingerprints, audit-failure rollback for hold/release, missing audit proof, corrupted counter refusal, closed groups, capacity constraints and restrictive deletion. No journal is created or changed. The group editor, availability/history controls and existing permission gates are local until browser acceptance, exact-head CI and reviewed migration/deployment checks finish. Full group invoice/issuance linkage and exact reference visual/print parity remain open.

Browser acceptance subsequently completed on the disposable application: selected the human-readable group number and customer, checked capacity3/reserved0/available3, held2 seats, confirmed BOOKED, released, and checked available3 again. The saved status and history updated at each step. The shared selector was corrected to display groupNumber instead of its internal ID. No document overflow at actual1280px or390px viewports; the temporary override was reset and the synthetic application/database stopped. Both builds, lint/type checks, 196 backend and19 staff tests passed. Exact final-commit CI and production migration/deployment remain outstanding at this point.

The group-seat and voucher-activity increment was subsequently deployed as PR59 mergee22d60b21fdb825890a19c7e1f0b3846ca935e2f. Head and merge CI each passed all20steps;25migrations complete, schema diff empty, private access verified and business counts unchanged. Live health and anonymous API denial passed. This does not close the remaining group pricing, issuance/provider and reference visual gaps.

### 2026-12-07 combined customer invoice statement

Added a dedicated customer/date-range workspace over the existing globally protected report service, CSV and branded combined PDF. It combines linked ticket, hotel, transport, package, general and visa sources by their first posted sale date. Exact customer receivable debits/allocated credits include posted/reversed activity through the selected inclusive UTC end day. Credits can be receipts, refunds or reversals; they are not labeled cash paid. Unallocated credits, missing sources, drafts, nonreceivable accounts, typed-source mismatches and different customers are excluded. Current source ownership, current receivable hierarchy and company base-currency label apply. This is a read-only statement, with no new invoice, batch payment allocation, receipt or journal.

One bounded grouped query selects up to5000sources over1–366days; existing pagination and safe CSV apply. Combined PDF is capped at1000sources and prints the full selected result rather than the visible UI page. Only customer-facing references and receivable balances are selected; supplier costs are not fetched or printed. No migration or new dependency.

Disposable PostgreSQL17 passed all six service types, date endpoints, original/reversal/receipt credits, earlier/later cohort exclusion, draft/orphan/other-customer/nonreceivable/typed-source exclusion, historical child accounts, exact90071992547409.91, CSV escaping, pagination, invalid filters and unchanged journals. All197backend and19staff tests, lint/type checks, production build and Hostinger packaging passed. A105invoice PDF produced10rendered pages; every invoice including the last and exact totals was text-verified, and the rendered pages were visually checked. Browser selected a customer and date period, showed6sources (ticket debit0.30/credit0.22/balance0.08), downloaded6CSVrows and opened the actual2page combined PDF. No desktop document overflow. Synthetic application/database stopped. Exact-commit CI and deployment remain pending for this increment.
