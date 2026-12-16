"use client";
import {useRef,useState,type FormEvent} from "react";
import {ReferenceInput} from "./ManagementWorkspace";
import {foreignRefundPricing} from "../../../backend/packages/config/foreign-refund-pricing.cjs";
import {verifiedForeignTransportPreview,verifyForeignTransportRefundLine,type ForeignTransportPreviewRow,type ForeignTransportRefundMetadata} from "@/lib/foreign-transport-refund";
import {receiptRetryKey,savedReceiptRetryKey,clearReceiptRetry} from "@/lib/receipt-retry";
import {canonicalMoney} from "@/lib/staff-management";
import {moneyCents} from "@/lib/accounting-money";
type Row=ForeignTransportPreviewRow&{customerFeeNative:string;supplierFeeNative:string;refundROE:string};
const control="w-full rounded border border-line bg-white px-3 py-2",button="rounded border border-line bg-white px-4 py-2 disabled:opacity-50";
const reference=(name:string,label:string)=>({name,label,reference:"chart-of-accounts",type:"String",required:true,nullable:false});
export function ForeignTransportRefundForm({invoiceId,username,disabled=false,onBusyChange,onCancelled}:{invoiceId:string;username:string;disabled?:boolean;onBusyChange:(value:boolean)=>void;onCancelled:(value:unknown)=>void}){
 const [rows,setRows]=useState<Row[]|null>(null),[invoiceDate,setInvoiceDate]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");const posting=useRef(false),scope=`foreign-transport-refund:${username}:${invoiceId}`;
 const prices=rows?.map(row=>{try{return foreignRefundPricing({original:row.original,receipt:row.receipt,customerFeeNative:canonicalMoney(row.customerFeeNative),supplierFeeNative:canonicalMoney(row.supplierFeeNative),refundROE:row.refundROE});}catch{return null;}})||[];
 const valid=!!rows?.length&&prices.every(Boolean),earliest=[invoiceDate,...(rows?.map(row=>row.receiptDate.slice(0,10))||[])].sort().at(-1),today=new Date().toISOString().slice(0,10);
 const markBusy=(value:boolean)=>{setBusy(value);onBusyChange(value);};
 const message=async(response:Response)=>{const body=await response.json().catch(()=>null);return typeof body?.message==="string"?body.message:"Quoted refund request could not be confirmed.";};
 const confirm=(raw:unknown)=>{
  const value=raw as {id?:string;bookings?:{id:string;foreignPricing?:ForeignTransportPreviewRow["original"]}[];cancellation?:{settlement?:{method?:string;lines?:{bookingId:string;originalPaid:string;customerFee:string;supplierFee:string;refundAmount:string;foreign?:ForeignTransportRefundMetadata}[]}}};
  const settlement=value?.cancellation?.settlement;
  if(value.id!==invoiceId||!Array.isArray(value.bookings)||!settlement||!["CASH","BANK"].includes(settlement.method||"")||!Array.isArray(settlement.lines)||settlement.lines.length!==value.bookings.length||new Set(settlement.lines.map(row=>row.bookingId)).size!==value.bookings.length)throw new Error("Saved quoted refund needs review; preserve its submission key.");
  for(const line of settlement.lines)verifyForeignTransportRefundLine(line,value.bookings.find(row=>row.id===line.bookingId)?.foreignPricing);
  onCancelled(raw);clearReceiptRetry(localStorage,scope);
 };
 async function load(){
  markBusy(true);setError("");try{
   if(savedReceiptRetryKey(localStorage,scope))throw new Error("Check the pending saved refund before reviewing another request.");
   const response=await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}/foreign-refund-preview`,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(30000)});if(!response.ok)throw new Error(await message(response));
   const value=verifiedForeignTransportPreview(await response.json(),invoiceId);setInvoiceDate(value.invoiceDate.slice(0,10));setRows(value.rows.map(row=>({...row,customerFeeNative:"0.00",supplierFeeNative:"0.00",refundROE:""})));
  }catch(e){setError(e instanceof Error?e.message:"Refund preview unavailable.");}finally{markBusy(false);}
 }
 async function recover(){
  markBusy(true);setError("");try{const key=savedReceiptRetryKey(localStorage,scope);if(!key)throw new Error("No pending quoted refund submission was found.");const response=await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}/foreign-refund/submission/${encodeURIComponent(key)}`,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(30000)});if(response.status===404){clearReceiptRetry(localStorage,scope);throw new Error("No refund is recorded for that submission. Reload the original receipt review before posting.");}if(!response.ok)throw new Error(await message(response));confirm(await response.json());}catch(e){setError(e instanceof Error?e.message:"Saved refund is not confirmed.");}finally{markBusy(false);}
 }
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(posting.current||!rows||!valid)return;posting.current=true;markBusy(true);setError("");
  try{const form=new FormData(event.currentTarget),payload={date:form.get("date"),reason:form.get("reason"),method:form.get("method"),reviewed:form.get("reviewed")==="yes",supplierCreditReviewed:form.get("supplierCreditReviewed")==="yes",lines:rows.map((row,index)=>{const pricing=prices[index]!,delta=moneyCents(pricing.gainPKR)+moneyCents(pricing.lossPKR);return {bookingId:row.bookingId,reviewToken:row.reviewToken,customerFeeNative:row.customerFeeNative,supplierFeeNative:row.supplierFeeNative,refundROE:row.refundROE,...delta>BigInt(0)?{differenceAccountId:String(form.get(`difference_${index}`)||"")}: {}};})};
   const key=await receiptRetryKey(localStorage,scope,payload),response=await fetch(`/api/v1/workflows/transport-invoices/${encodeURIComponent(invoiceId)}/cancel-and-refund-foreign`,{method:"POST",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json","Idempotency-Key":key},body:JSON.stringify(payload),signal:AbortSignal.timeout(45000)});
   if(!response.ok){if(response.status===400||response.status===404)clearReceiptRetry(localStorage,scope);throw new Error(await message(response));}confirm(await response.json());
  }catch(e){setError(e instanceof Error?e.message:"Refund outcome uncertain; check the saved submission.");}finally{posting.current=false;markBusy(false);}
 }
 return <section className="space-y-3 rounded border border-line p-4"><h2>Cancel and refund fully settled quoted trips</h2><p>Review every trip’s original allocated foreign receipt. Enter retained fees in the original selling/buying currencies, the agreed refund ROE, and any required settlement-difference ledger. This records the agency’s cancellation and payout; supplier reservations and external transfers remain separate.</p>{error&&<p role="alert">{error}</p>}<button className={button} type="button" disabled={busy||disabled} onClick={()=>void load()}>Review original quoted receipts</button><button className={button} type="button" disabled={busy||disabled} onClick={()=>void recover()}>Check saved quoted refund</button>
 {rows&&<form onSubmit={submit}><fieldset disabled={busy||disabled} className="space-y-4"><legend>Review native fees and actual PKR payout</legend><label>Date (UTC)<input className={control} type="date" name="date" min={earliest} max={today} defaultValue={today} required/></label><label>Reason<textarea className={control} name="reason" required maxLength={1000}/></label><label>Recorded payout method<select className={control} name="method" required defaultValue=""><option value="" disabled>Select</option><option value="CASH">Cash (PKR)</option><option value="BANK">Bank (PKR)</option></select></label>
 {rows.map((row,index)=>{const price=prices[index],gain=price&&moneyCents(price.gainPKR)>BigInt(0),loss=price&&moneyCents(price.lossPKR)>BigInt(0);return <fieldset key={row.bookingId} className="space-y-2 rounded border border-line p-3"><legend>Trip {index+1}</legend><p>Allocated receipt {row.receipt.currency} {row.receipt.nativeAmount} · Actual received PKR {row.receipt.actualPKR}</p>{(["customerFeeNative","supplierFeeNative","refundROE"] as const).map(field=><label className="block" key={field}>{field==="customerFeeNative"?`Retained customer fee (${row.original.selling.currency})`:field==="supplierFeeNative"?`Retained supplier cost (${row.original.buying.currency})`:"Agreed refund ROE (PKR per selling currency unit)"}<input className={control} inputMode="decimal" required value={row[field]} onChange={event=>setRows(prior=>prior!.map((value,i)=>i===index?{...value,[field]:event.target.value}:value))}/></label>)}{price&&<p>Recorded payout {price.payout.currency} {price.payout.amount} = PKR {price.payout.baseAmount}. Settlement gain PKR {price.gainPKR}; loss PKR {price.lossPKR}.</p>}{(gain||loss)&&<ReferenceInput key={gain?"gain":"loss"} field={reference(`difference_${index}`,gain?"Settlement gain ledger (Revenue)":"Settlement loss ledger (Expense)")} value="" disabled={busy||disabled}/>}</fieldset>;})}
 <label className="flex gap-2"><input name="reviewed" value="yes" type="checkbox" required/>I reviewed the complete original receipts, native fees and actual PKR payout.</label><label className="flex gap-2"><input name="supplierCreditReviewed" value="yes" type="checkbox" required/>I reviewed the stated supplier cost credit and retained supplier cost.</label><button className={button} disabled={!valid}>Cancel all trips and record quoted refund</button></fieldset></form>}
 </section>;
}
