# Foreign invoice refund and supplier settlement batch

Status: review branch `redesign/foreign-completion-20261217`, draft PR67. No production migration or deployment for this batch yet. Production remains the verified PR66 release. Both additive migrations are unapplied; the prior45 migration identities must remain unchanged.

## Recorded supplier payment

Select complete original foreign AP/COST quotation lines for one supplier, branch and currency, up to100 lines across25 sources. General, visa, ticket, hotel, package and transport original cost journals are reconstructed from saved commercial quotations before allocation. Unassigned legacy supplier debits are excluded rather than inferred into a currency. The recorded PKR CASH/BANK payment clears historical booked AP, records actual cash and an explicitly chosen exchange gain/loss account. Original native quotes and prices remain unchanged. Typed unique allocations, immutable payment/journal/source evidence, idempotent submission recovery and an atomic audit protect the result.

This records a payment already made; it does not send a bank transfer or create foreign-bank custody balances. Partial original-line native allocations and inferred allocation of old unassigned payments are unsupported.

## Complete quoted invoice refund

Standalone ticket, hotel, package, general and visa invoices can be refunded after their complete original foreign customer balances have been explicitly allocated through foreign customer settlement. Each original commercial unit is paired with its exact original AR/AP quotation, receipt allocation and supplier. Native customer fees, retained supplier costs, agreed refund rate, CASH/BANK method and any required difference ledger are reviewed separately.

Original SALE/COST journals remain posted and immutable, with exact opposite native quotation legs. New journals retain the customer fee and supplier cost and record the actual PKR customer payout. A supplier already paid before cancellation therefore has a recorded recoverable supplier credit; no supplier cash return is assumed. Full retained customer fees may produce zero customer payout. Original invoice prices and receipts are not rewritten. Ticket status becomes REFUNDED; hotel/package/service status becomes CANCELLED. Source status transitions require complete typed refund, journal and audit evidence.

The existing complete transport foreign refund path remains separate; its reviewed cancellation is also admitted after an original quoted supplier payment, leaving an explicit supplier recoverable credit. Group-seat tickets, group packages, linked operational package children and processed visa-application links require their own reviewed operational reversal; this form rejects them. Fully mixed/unquoted commercial units, zero-selling units and zero-cash allocated units are excluded. Hotel stays that have started cannot be fully cancelled here. Do not describe these bounds as complete private Assan/provider/BSP equivalence.

Customer PDF confirmations support included/excluded prices and project only selling/native customer fee, refund rate and actual cash. Buying quotations, retained supplier cost and internal exchange-difference data are omitted. Both new forms have recoverable submission keys and paged immutable history. Global finance authorization is enforced on the page and API; anonymous and branch staff cannot post these operations.

## Evidence

Supplier head230f1514c87d769ae3cb80cbbb6a12848c1dac47 passed all21 CI stages (49942974756), including synthetic PostgreSQL17 actual-cash/native closure, concurrent retries, audit rollback, source isolation and100 identical quote units.

Shared refund/UI headdd95a9a7d137dc0c6b4a6be4b17c36c6b8f23f3b passed all21 CI stages (49945170423/job153942955704). Extended head7cfd020f699bd0c72af14be3fd422cf820ee0061 also passed all21 (49946893490/job153948852778), including all five newly supported invoice families, customer and supplier settlements, four concurrent refund retries per invoice, audit rollback, stale token and fee bounds, full-fee zero-cash refund,100-unit boundary, actual PKR cash-flow reconciliation, native customer closure, recorded supplier credit, immutable source/child history and customer PDF privacy. Both complete dependency audits passed. The added paid-supplier transport cancellation regression requires a fresh exact-head CI pass.

API/website TypeScript and scoped frontend lint pass locally. Native Git, local native tsx/esbuild/sharp/SSH execution remain blocked by Windows Application Control; approved GitHub connector and Linux CI are used without weakening that policy.

## Visual acceptance

The saved59-screen reference inventory is available, but the live Assan Accounts tab currently displays its login form. A fresh authenticated visual comparison is not established. Do not mark final screen matching or this shared deployment complete without that comparison and the final release checks. No reference records have been submitted or changed.
