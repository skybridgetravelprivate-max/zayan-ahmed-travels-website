import { Prisma } from "@prisma/client";

type Source = { module: string | null; sourceId: string | null };
export type LedgerDetail = { source: string; reference: string; travelDateUTC: string; ticketNumber: string; pnr: string; airline: string; sector: string; sourceStatus: string };
const missing = "Not recorded";
const text = (s: string | null | undefined) => s?.trim() || missing;
const day = (d: Date | null) => d?.toISOString().slice(0,10) || missing;
/** Enrich journal lines without joining/multiplying their amounts. Only recorded source IDs are used. */
export async function ledgerDetails(tx: Prisma.TransactionClient, sources: Source[]) {
  const result = new Map<string, LedgerDetail>();
  for (const module of ["ticket","reservation","transport","umrah","service","visa"]) {
    const ids = [...new Set(sources.filter(s => s.module === module && s.sourceId).map(s=>s.sourceId!))];
    for(let start=0;start<ids.length;start+=500) {
      const where = {id:{in:ids.slice(start,start+500)}};
      const base = (reference: string, travelDateUTC: string, status: string): LedgerDetail => ({source:module,reference,travelDateUTC,ticketNumber:missing,pnr:missing,airline:missing,sector:missing,sourceStatus:status});
      if(module === "ticket") for(const row of await tx.ticketSale.findMany({where,select:{id:true,ticketNumber:true,departureAt:true,sector:true,status:true,pnr:{select:{pnr:true}},airline:{select:{name:true}}}})) result.set(module+":"+row.id,{...base(text(row.ticketNumber),day(row.departureAt),row.status),ticketNumber:text(row.ticketNumber),pnr:text(row.pnr?.pnr),airline:text(row.airline?.name),sector:text(row.sector)});
      if(module === "reservation") for(const row of await tx.hotelBooking.findMany({where,select:{id:true,bookingNumber:true,checkIn:true,status:true}})) result.set(module+":"+row.id,base(row.bookingNumber,day(row.checkIn),row.status));
      if(module === "transport") for(const row of await tx.transportBooking.findMany({where,select:{id:true,bookingNumber:true,tripDate:true,route:true,status:true}})) result.set(module+":"+row.id,{...base(row.bookingNumber,day(row.tripDate),row.status),sector:text(row.route)});
      if(module === "umrah") for(const row of await tx.umrahBooking.findMany({where,select:{id:true,bookingNumber:true,departureDate:true,status:true}})) result.set(module+":"+row.id,base(row.bookingNumber,day(row.departureDate),row.status));
      if(module === "service" || module === "visa") for(const row of await tx.serviceInvoice.findMany({where:{...where,kind:module === "visa" ? "VISA" : "GENERAL"},select:{id:true,invoiceNumber:true,status:true}})) result.set(module+":"+row.id,base(row.invoiceNumber,missing,row.status));
    }
  }
  return (source: Source): LedgerDetail => result.get(source.module+":"+source.sourceId) ?? {source:text(source.module),reference:source.sourceId ? "Source unavailable" : "No linked source",travelDateUTC:missing,ticketNumber:missing,pnr:missing,airline:missing,sector:missing,sourceStatus:missing};
}
