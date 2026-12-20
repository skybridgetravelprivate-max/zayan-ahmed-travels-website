# Partial foreign allocation — 20 December 2026

## Status

The calculation foundation passed CI at19524e76702dddc1613247ec5d5799195202beab. Partial supplier payment API, immutable database chains and staff UI are now implemented on the same shared draft branch, under PostgreSQL/browser acceptance. Customer partial receipts remain open. Nothing in this batch is production-deployed; this is not complete Assan equivalence.

## Exact allocation contract under implementation

The original immutable quotation supplies currency, action, rate, native total and booked PKR. For a portion, compute original-rate conversions at cumulative native totals before and after the portion. Their difference is the booked amount cleared. The final cumulative total must equal the original quotation, leaving exactly zero native and booked balance. Do not round each portion independently: SAR0.03 at1.5 originally books PKR0.05, and three0.01 portions clear0.02/0.01/0.02 rather than0.06.

Each separately recorded cash event uses its own explicitly agreed MULTIPLY ROE. Receipt gain equals actual cash minus booked amount; supplier payment gain has the inverse sign. Original DIVIDE quotes remain DIVIDE for booked evidence. No live rate feed, foreign bank custody, provider transfer or inferred refund is added.

`foreignPartialAllocationPricing` validates exact strings, original quotation integrity, prior cumulative booked/native reconciliation, positive portions, over-allocation, nonzero cash and supported ranges. It returns both cumulative quotation proofs. A portion's booked PKR must not be persisted as an ordinary original-rate quotation: independent conversion can differ by a cent. The calculator cannot authorize a transaction or prove client-supplied history.

## Remaining integration gates

1. Add separate immutable typed allocation chains and indexed restrictive relationships. Preserve existing unique complete-line allocations and historical migration identities.
2. Lock source, original journal line and allocation chain in a consistent order. Read prior totals from validated database history. Concurrent submissions must serialize and reject stale or excessive native amounts.
3. Project valid native/PKR journal evidence without forged quotation snapshots or zero-value journal lines. Handle sub-cent booked portions explicitly rather than silently dropping native amounts.
4. Reconcile receipt/payment records, invoice paid totals, actual cash-flow, customer and supplier ledgers, review holds, write-disable flags, dates and branch/person ownership in the same transaction.
5. Update existing full settlement, generic receipt/payment, cancellation/refund and source-edit guards so the new history cannot be double allocated, erased or bypassed. Existing full refunds must reject new partial history until a complete matching proof is implemented.
6. Add authoritative preview/post/recovery/history plus browser controls and customer-safe PDF evidence. Do not accept a supplied prior amount as authority.
7. Real PostgreSQL tests: concurrent distinct/retried requests, stale tokens, over-allocation, immutable history, SQL bypass attempts, every source family, audit rollback, date/scope/role denial and exact nominal/book/cash closure. Then shared CI, browser/print acceptance and one release with the other completed work.

## Verification

Twenty targeted pure-money tests passed locally, including eight new partial-allocation cases. The new cases cover partitioned rounding boundaries, original MULTIPLY/DIVIDE conversion, all supported foreign currency codes, inverse supplier FX, amounts beyond JavaScript Number safe precision, immutable inputs, malformed/tampered history and complete-allocation compatibility. TypeScript declaration check passes. The spec is added to the existing backend test command, so CI cannot omit it. This evidence does not replace integration, PostgreSQL or browser acceptance.

Saved proof reader recomputes the entire calculation and compares every original/cumulative/cash quotation, amount, remaining total, direction, version and completion flag. Modified, missing or extra evidence is rejected before a caller uses it in history or PDF. This validates arithmetic only; authoritative source association, actor scope and immutable SQL history remain integration requirements.

## Partial supplier implementation under acceptance

One original COST/AP quotation per recorded PKR payment, with an indexed restrictive chain of up to1000 installments. Server reads/revalidates locked history and issues a review token tied to the preceding record. Original source prices, cost journal, every installment/payment/journal and service lines are immutable; complete-line and partial allocation cannot overlap. Receipt posting on the original customer invoice remains permitted. Operational refund/cancellation of a partially supplier-settled source stays blocked until a matching reviewed reversal exists.

Cumulative original AP debit and previous cumulative AP credit preserve valid original quotation snapshots, including zero-booked final native residuals, while separate actual PKR cash and gain/loss lines balance. A first amount whose cumulative booked value rounds to zero is rejected because the journal contract requires a positive PKR line; no native amount silently disappears. History retains the remaining amount at each installment, not a promise that the current balance is unchanged.

The staff form recomputes preview amounts and verifies returned evidence/party/source before clearing the durable retry key. Uncertain failures retain it; a definite rolled-back rejection can release it. Super Admin page/API gates, business-write flag, paged history, branch/date/supplier checks and audit rollback remain required. No bank transfer is sent.

First supplier CI attempt0d278b89967e5964a66fe147de319b74f3efc62d passed build, unit/API/HTTP and earlier PG suites. The new PG suite reached the first successful payment and replay assertions, then exposed a fixture expectation: the existing debit-minus-credit supplier report correctly displays a remaining payable as-6.00, not+6.00. The expectation is corrected without changing report logic. Full acceptance remains pending for the next exact head, including six source families, zero-booked residual, direct-SQL tamper guards, competing requests and rollback.
Exact shared UI/service head42f2f92c730c393f42346f2bc71ca2121a875557 passed all23 CI stages in run50595468274/job156118404731, including the new real PostgreSQL six-family partial payment journey, competing request tokens, actual cash/native closure, audit rollback, SQL history protection and all three frontend confirmation/residual tests. Both full dependency audits passed. Browser/PDF acceptance, customer partial receipts and the broader parity backlog remain open.

Further pre-release review adds a deferred journal-owner constraint so an unbacked journal cannot spoof the partial-payment module, freezes source identity/soft-delete fields and posted service status, and tests the owner rejection. Generated Prisma SQL identified the long original-line/position unique-index name as `SupplierForeignPartialPayment_originalJournalLineId_positio_key`; the unapplied migration now uses that exact name, with a separate leading branch FK index. Fresh exact-head CI is required for these final refinements. No production migration or deployment.
Final indexed/typed-owner supplier head4689b8b5216ce637b8c9d9680d77e42370f2ff2c passed all23 CI stages50596176593/job156120676667. The next print increment adds an authorized internal payment PDF using the same complete source/payment/journal proof read, with a saved-form print link. Tests check content projection, non-SuperAdmin/unknown-record denial before rendering, actual PDF bytes and private/no-store headers. Local API TypeScript and scoped PDF/UI lint pass; exact-head PDF runtime acceptance is pending. No production deployment.
Payment print head27b4e6e2a98aeb2ffff064e6e41eb492f4c2e63b passed all23 stages50596606237/job156121987995, including actual PDFKit output/private headers and print authorization/projection tests. A dedicated foreign-partial fixture TypeScript configuration is now included in CI because production API compilation intentionally excludes spec files. The cloned stale-proof test uses its validated JSON snapshot rather than an unrefined nullable database JsonValue. Local fixture typecheck passes.

Final arithmetic refinement uses exact PostgreSQL numeric div() on scaled integer cents for original DIVIDE quotations. This matches the shared BigInt half-up quotient without an intermediate finite-scale decimal division. Added PG comparisons for ties, large money and eight-decimal rates. This is a refinement of the same unapplied migration; a new exact-head CI pass remains required. Production remains unchanged and browser/visual acceptance is still open.