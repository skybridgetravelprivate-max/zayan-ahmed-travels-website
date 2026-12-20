# Partial foreign allocation — 20 December 2026

## Status

Calculation foundation only, on the shared remaining-parity branch. Not an enabled payment/receipt workflow, not production-deployed and not complete Assan equivalence. Existing complete-line settlements and refund contracts remain unchanged.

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
