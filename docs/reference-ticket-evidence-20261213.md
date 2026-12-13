# Ticket reference comparison — 13 December 2026

The authenticated entry-ticket-voucher form was inspected with synthetic unsaved figures. No accounts were selected, no invoice was submitted and no booking changed.

Observed GDS choices are SABRE, TRAVELPORT, AMADEUS, WEB, GROUP TICKET and AKBAR TRAVEL. Sector type is INTERNATIONAL or DOMESTIC. These are manually recorded choices, not provider verification. The CRM voucher form now records these optional values in a version2 route snapshot in the existing itinerary JSON column. Legacy version1 flight snapshots retain their behavior. Missing historical GDS is not inferred from airline, supplier or agent.

The GDS ticket report selects first posted/reversed SALE journal dates, displays source buying/selling/profit and current ticket status, and allows explicit GDS/unknown filtering. Rows retain their stored currency. It is a ticket-source report, not net ledger activity or BSP settlement. Existing Super Admin authorization, pagination, CSV and internal PDF infrastructure apply. No additional posting or schema migration is introduced for route metadata or this report.

## Unsaved calculation observations

With basic fare10000, other taxes2000 and selling input15000, base buying is12000 and selling15000. The following were each tested individually at10%, with all other adjustments zero:

| Adjustment | Displayed amount | Buying | Selling |
|---|---:|---:|---:|
| Basic Fare CHGS | 1000 | 12000 | 16000 |
| Total Fare CHGS | 1200 | 12000 | 16200 |
| Buying PSF | 1000 | 13000 | 15000 |
| Party Comm | 1000 | 12000 | 14000 |
| Airline Comm | 1000 | 11000 | 15000 |
| PSF | 1000 | 12000 | 16000 |

With buying SAR atROE75 and selling USD atROE76, the unadjusted totals were900000 and1140000. Individually applying the same adjustments produced buying/selling of900000/1216000,900000/1231200,975000/1140000,900000/1064000,825000/1140000 and900000/1216000 respectively, in the same table order. Although fixed-adjustment labels say PKR, these displayed adjustments were multiplied by the corresponding quotation ROE. That label/calculation inconsistency must be resolved explicitly in the implementation, rather than labelling a foreign adjustment PKR.

These samples establish displayed arithmetic for these inputs only. Combined interactions, manual fixed-amount overrides, withholding controls, tax-code aggregation, rounding boundaries and persisted ledger treatment are not established. This change records route metadata/reporting; it does not yet implement the detailed charge calculator or claim fee/commission parity.
