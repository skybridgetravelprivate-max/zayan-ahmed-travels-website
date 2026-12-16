import {BadRequestException} from "@nestjs/common";
import type {JournalLineInput} from "../finance/accounting.service";
import {money} from "../finance/money";
import {journalForeignSide} from "../finance/journal-quotation";
import type {ForeignRefundSnapshot} from "../../../../packages/config/foreign-refund-pricing.cjs";
type Accounts={ar:string;cash:string;revenue:string;cogs:string;ap:string;difference?:string};
/** Clear the original receivable with its original nominal quote; separately retain fees and actual payout. */
export function foreignTransportRefundLines(pricing:ForeignRefundSnapshot,accounts:Accounts,customerId:string,supplierId:string|null){
 const sale=pricing.original.selling,fee=pricing.customerFee,payout=pricing.payout;
 const lines:JournalLineInput[]=[{accountId:accounts.ar,debit:money(sale.baseAmount,true),credit:0,partyType:"customer",partyId:customerId,foreignPricing:journalForeignSide(sale)!}];
 if(money(fee.baseAmount).greaterThan(0))lines.push({accountId:accounts.revenue,debit:0,credit:money(fee.baseAmount),foreignPricing:fee});
 if(money(payout.baseAmount).greaterThan(0))lines.push({accountId:accounts.cash,debit:0,credit:money(payout.baseAmount),foreignPricing:payout});
 const gain=money(pricing.gainPKR),loss=money(pricing.lossPKR);
 if(gain.plus(loss).greaterThan(0)){
  if(!accounts.difference)throw new BadRequestException("Select the reviewed settlement-difference ledger");
  lines.push({accountId:accounts.difference,debit:loss,credit:gain});
 }
 const retained=money(pricing.retainedSupplierCost.baseAmount);
 if(retained.greaterThan(0)&&!supplierId)throw new BadRequestException("Retained supplier cost requires its original supplier");
 const supplierLines:JournalLineInput[]=retained.greaterThan(0)?[{accountId:accounts.cogs,debit:retained,credit:0,foreignPricing:pricing.retainedSupplierCost},{accountId:accounts.ap,debit:0,credit:retained,partyType:"supplier",partyId:supplierId!,foreignPricing:pricing.retainedSupplierCost}]:[];
 return {payout:lines,supplierFee:supplierLines};
}
