# General invoice currency comparison — 13 December 2026

An authenticated, read-only reference review used synthetic, unsaved number inputs on `accounts/entry-invoice-voucher` and inspected the controls on `accounts/quick-invoice-voucher`. No reference invoice was submitted, no customer/supplier was selected and no reference record was changed.

General invoice has independent buying/selling currency, foreign amount and ROE controls. Observed codes: PKR, SAR, AED, USD, GBP, QTR and INR. QTR is preserved as the reference's quotation label; this does not establish an ISO code or a foreign ledger. Quick invoice instead has quantity and independent PKR unit rates.

| Synthetic input | Displayed reference PKR |
|---|---:|
| SAR100.25 ×75.1234 buying | 7531.12 |
| USD200.10 ×76.1 selling | 15227.61 |
| Difference | 7696.49 |
| 1 ×1.005 | 1.00 |
| 1 ×2.675 | 2.67 |
| 0.10 ×0.2 | 0.02 |

The two tie examples display binary floating-point rounding artifacts. The CRM deliberately retains exact decimal, half-up rounding: 1.01 and2.68 respectively. Both client preview and server validation use the same pure integer implementation. A general foreign invoice has one quantity-one line, with PKR buying/selling values validated against its immutable conversion snapshot. It has no additional tax/discount; quick invoices retain the existing quantity/rate behavior. Foreign balances, foreign receipts, automatic rate feeds, commission/tax interpretations and FX revaluation are not implemented by this change.

The additive Prisma-generated migration stores a nullable `ServiceInvoice.foreignPricing` snapshot on the existing private table. Existing rows, amounts, RLS and grants are unchanged. The existing Prisma migration workflow is used; the native Supabase CLI is blocked by Windows Application Control and no protection was bypassed. Shape/reconciliation constraints reject inconsistent base amounts. All posting, audit and snapshot writes share the existing transaction and retry proof. Customer PDFs show only selling quotation/rate in included-price output and never print the buying quotation.

Fresh navigation also exposed Foreign Accounts, Foreign Trial Balance, Foreign Profit/Loss, a Foreign Voucher section and Full Umrah Package section beyond the older59-screen inventory. These require comparison before claiming that the old inventory is exhaustive. Visible arithmetic alone does not confirm the reference's saved journal behavior.

This work remains on the final shared branch. Database, exact-commit CI, browser and rendered-PDF acceptance must pass before the batch can be released. The nine-area final checklist remains open.
