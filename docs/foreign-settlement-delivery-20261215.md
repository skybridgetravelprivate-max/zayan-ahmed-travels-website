# Recorded foreign customer settlement

Core implementation passed complete CI49420248954 at a10b17997a9e77da1bbb44d5858e477b9109ff3c, including all six source families and 100 original package units. Final cash-flow snapshot refinement awaits fresh CI; browser verification remains open. Not deployed.

- Explicit PKR CASH/BANK receipt against complete original foreign SALE/AR quotation lines, one customer, branch and currency.
- Up to 100 original lines across 25 invoices. One receipt per invoice; all its original quote pairs retained separately in that receipt journal. Duplicate original quotes retain multiplicity.
- Receipt.amount and invoice paid/balance retain historical booked PKR. Actual PKR cash is recorded separately, with an explicitly selected posting Revenue/Expense settlement-difference ledger. The difference can include original unit rounding even when the agreed ROE is unchanged.
- Header and allocations, source commercial pricing, original SALE, receipt and difference-journal financial evidence become immutable. Deferred SQL checks reconcile grouped receipt quotes with EXCEPT ALL, not just existence.
- Customer receipt projection shows actual allocated PKR cash; priced mode may show native amount and agreed settlement rate, never internal historical book rate or gain/loss ledger.
- Existing unassigned PKR receipts are excluded. No invented inverse native allocation, partial original-line settlement, supplier payment, foreign bank custody, automatic rates or external money transfer.
- Refund/reissue/cancellation of allocated sources remains blocked pending a reviewed currency-credit/payout workflow. This increment does not close those remaining matching gaps.

Local checks: API and website TypeScript, UI lint, four pure math tests and three compiled input/authority tests passed. Added synthetic PostgreSQL journey for grouped hotel quotes, concurrent retries, book/cash/native ledger reconciliation, loss, audit rollback and history immutability. PostgreSQL runtime and customer UI verification still required.
