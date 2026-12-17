import {foreignLinePricing} from "../../backend/packages/config/foreign-pricing.cjs";
import {verifiedForeignCandidates,type ForeignCandidate} from "./foreign-settlement";
import {moneyCents} from "./accounting-money";
export type SupplierCandidates={supplier:string;branch:string;currency:string;paidCurrency:"PKR";excluded:number;rows:ForeignCandidate[]};
export function verifiedSupplierCandidates(raw:unknown,currency:string):SupplierCandidates{
 const v=raw as SupplierCandidates;if(!v||v.paidCurrency!=="PKR"||typeof v.supplier!=="string")throw new Error("Supplier balances could not be verified.");
 verifiedForeignCandidates({...v,customer:v.supplier,receivedCurrency:"PKR"},currency);return v;
}
export type SavedSupplierSettlement={id:string;settlementNumber:string;date:string;supplier:string;currency:string;roe:string;nativeAmount:string;bookedPKR:string;paidPKR:string;gainPKR:string;lossPKR:string;paidCurrency:"PKR";method:string;paymentId:string;paymentNo:string;allocations:{lineId:string;reference:string;nativeAmount:string;bookedPKR:string;paidPKR:string}[]};
export function verifiedSupplierSettlement(raw:unknown):SavedSupplierSettlement{
 const v=raw as SavedSupplierSettlement;const amount=(n:unknown)=>typeof n==="string"&&/^\d{1,16}\.\d{2}$/.test(n),id=(n:unknown)=>typeof n==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(n);
 if(!v||!/^sfs_[a-f0-9]{64}$/.test(v.id)||typeof v.settlementNumber!=="string"||typeof v.supplier!=="string"||!id(v.paymentId)||typeof v.paymentNo!=="string"||v.paidCurrency!=="PKR"||!["CASH","BANK"].includes(v.method)||typeof v.date!=="string"||!Number.isFinite(Date.parse(v.date))||new Date(v.date).toISOString()!==v.date||!Array.isArray(v.allocations)||!v.allocations.length||v.allocations.length>100||new Set(v.allocations.map(a=>a.lineId)).size!==v.allocations.length||![v.nativeAmount,v.bookedPKR,v.paidPKR,v.gainPKR,v.lossPKR].every(amount))throw new Error("Supplier settlement is unconfirmed; check saved submission before posting again.");
 const p=foreignLinePricing({currency:v.currency,amount:v.nativeAmount,roe:v.roe,action:"MULTIPLY"});let native=BigInt(0),book=BigInt(0),paid=BigInt(0);
 for(const a of v.allocations){if(!id(a.lineId)||typeof a.reference!=="string"||!a.reference||![a.nativeAmount,a.bookedPKR,a.paidPKR].every(amount)||moneyCents(a.nativeAmount)<=BigInt(0)||moneyCents(a.bookedPKR)<=BigInt(0))throw new Error("Original supplier allocations require review.");native+=moneyCents(a.nativeAmount);book+=moneyCents(a.bookedPKR);paid+=moneyCents(a.paidPKR);}
 const gain=moneyCents(v.gainPKR),loss=moneyCents(v.lossPKR);
 if(v.currency==="PKR"||p.baseAmount!==v.paidPKR||native!==moneyCents(v.nativeAmount)||book!==moneyCents(v.bookedPKR)||paid!==moneyCents(v.paidPKR)||paid<=BigInt(0)||gain-loss!==book-paid||(gain>BigInt(0)&&loss>BigInt(0)))throw new Error("Supplier native, cash and difference totals do not reconcile.");return v;
}
