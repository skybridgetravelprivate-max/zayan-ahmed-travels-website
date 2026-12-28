import { consultantActivity, consultantActivityBasis } from "./consultant-activity";
import { foreignLedger, foreignReportBasis } from "./foreign-ledger";
import { foreignControls, foreignControlBasis, foreignControlKeys } from "./foreign-controls";
import { ticketSales, ticketSalesBasis } from "./ticket-sales";
import { voucherActivity, voucherActivityBasis } from "./voucher-activity";
import { customerInvoices, customerInvoicesBasis, recoveryReportBasis } from "./customer-invoices";
import { airlineLedger, airlineLedgerBasis } from "./airline-ledger";
import { monthlyProfitLoss, monthlyProfitLossBasis } from "./monthly-profit-loss";
import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../common/prisma.service";
import { AccountingService } from "../finance/accounting.service";
import { upcomingServices } from "./upcoming-services";
import { serviceReportFilters, matchesServiceFilters } from "./service-report-filters";
import { accountLedger } from "./account-ledger";
import { periodTrialBalance } from "./period-trial-balance";
import { balanceSheet, dailyControlFlow, financialReportBasis } from "./financial-position";

function cityKey(city?: string | null, name?: string | null) {
  const blob = `${city || ""} ${name || ""}`.toLowerCase();
  if (/makkah|mecca|makka/.test(blob)) return "Makkah";
  if (/madinah|medina|madina/.test(blob)) return "Madinah";
  return (city || "Other").trim() || "Other";
}

function inRange(d: Date | null | undefined, from?: string, to?: string) {
  if (!d) return false;
  const dt = d.toISOString().slice(0, 10);
  if (from && dt < from) return false;
  if (to && dt > to) return false;
  return true;
}

const CATALOG = [
  { key: "foreign-cash-flow", label: "Foreign quoted cash movements", group: "Foreign accounting" },
  { key: "foreign-bank-flow", label: "Foreign quoted bank movements", group: "Foreign accounting" },
  { key: "foreign-valuation", label: "Foreign closing-rate valuation worksheet", group: "Foreign accounting" },
  ...["account-ledger", "customer-ledger", "supplier-ledger", "trial-balance", "profit-loss"].map(kind => ({ key: `foreign-${kind}`, label: `Foreign ${kind.replaceAll("-", " ")}`, group: "Foreign accounting" })),
  { key: "consultant-activity", label: "Consultant ledger activity", group: "Views/Analysis" },
  { key: "gds-tickets", label: "GDS ticket sales", group: "Views/Analysis" },
  { key: "recovery", label: "Invoice recovery / age", group: "Financial" },
  { key: "customer-invoices", label: "Combined customer invoices", group: "Financial" },
  { key: "voucher-activity", label: "Voucher activity", group: "Views/Analysis" },
  { key: "ksa-arrival", label: "Arrival Intimation", group: "KSA Intimation" },
  { key: "ksa-departure", label: "Departure Intimation", group: "KSA Intimation" },
  { key: "makkah-checkin", label: "Makkah Checkin", group: "KSA Intimation" },
  { key: "makkah-checkout", label: "Makkah Checkout", group: "KSA Intimation" },
  { key: "madinah-checkin", label: "Madinah Checkin", group: "KSA Intimation" },
  { key: "madinah-checkout", label: "Madinah Checkout", group: "KSA Intimation" },
  { key: "approval-booking", label: "Approval Summary (Booking)", group: "Views/Analysis" },
  { key: "approval-pax", label: "Approval Summary (PAX)", group: "Views/Analysis" },
  { key: "airline-ledger", label: "Airline ledger summary", group: "Views/Analysis" },
  { key: "daily-sale", label: "Daily Sale", group: "Views/Analysis" },
  { key: "occ-makkah", label: "Makkah Hotels Summary", group: "Hotel Occupancy" },
  { key: "occ-madinah", label: "Medina Hotel Summary", group: "Hotel Occupancy" },
  { key: "hotel-detail", label: "Single Hotel Detail", group: "Hotel Occupancy" },
  { key: "hotel-detail-2", label: "Single Hotel Detail 2", group: "Hotel Occupancy" },
  { key: "hotel-detail-3", label: "Single Hotel Detail 3", group: "Hotel Occupancy" },
  { key: "hotel-full", label: "Single Hotel Full Detail", group: "Hotel Occupancy" },
  { key: "receivables", label: "Accounts Receivable", group: "Financial" },
  { key: "receivables-summary", label: "Accounts Receivable Summary", group: "Financial" },
  { key: "trial-balance", label: "Trial Balance", group: "Financial" },
  { key: "head-wise-trial-balance", label: "Head-wise trial balance", group: "Financial" },
  { key: "period-trial-balance", label: "Period trial balance", group: "Financial" },
  { key: "monthly-profit-loss", label: "Monthly profit/loss", group: "Financial" },
  { key: "profit-loss", label: "Profit/Loss", group: "Financial" },
  { key: "balance-sheet", label: "Balance sheet", group: "Financial" },
  { key: "daily-cash-flow", label: "Daily cash flow", group: "Financial" },
  { key: "daily-bank-flow", label: "Daily bank flow", group: "Financial" },
  { key: "account-ledger", label: "Account ledger", group: "Financial" },
  { key: "customer-ledger", label: "Customer ledger", group: "Financial" },
  { key: "supplier-ledger", label: "Supplier ledger", group: "Financial" },
  { key: "upcoming-flights", label: "Upcoming ticket departures", group: "Scheduled services" },
  { key: "nearby-transport", label: "Upcoming transport", group: "Scheduled services" },
];

@Injectable()
export class ReportsService {
  constructor(
    private prisma: PrismaService,
    private accounting: AccountingService,
  ) {}

  catalog() {
    return CATALOG;
  }

  async run(key: string, q: Record<string, string>) {
    if (!CATALOG.some(report => report.key === key)) throw new BadRequestException("Unknown report");
    for (const field of ["from", "to"] as const) {
      if (q[field] && (!/^\d{4}-\d{2}-\d{2}$/.test(q[field]) || Number.isNaN(Date.parse(q[field])) || new Date(q[field]).toISOString().slice(0, 10) !== q[field])) {
        throw new BadRequestException("Report dates must be valid YYYY-MM-DD values");
      }
    }
    if (q.from && q.to && q.from > q.to) throw new BadRequestException("Report start must not follow its end");
    const isCsv = q.format === "csv";
    const maxPageSize = isCsv ? 50000 : 200;
    const page = Math.max(1, Number(q.page || 1));
    const pageSize = Math.min(maxPageSize, Math.max(1, Number(q.pageSize || (isCsv ? 50000 : 50))));
    if (!Number.isSafeInteger(page) || !Number.isSafeInteger(pageSize)) throw new BadRequestException("Use positive whole-number pagination");
    let rows: Record<string, unknown>[] = [];
    if (foreignControlKeys.includes(key)) {
      rows = await foreignControls(this.prisma, key, q);
    } else if (key.startsWith("foreign-")) {
      rows = await foreignLedger(this.prisma, key, q);
    } else if (key === "consultant-activity") {
      rows = await consultantActivity(this.prisma, q);
    } else if (key === "gds-tickets") {
      rows = await ticketSales(this.prisma, q);
    } else if (key === "recovery") {
      rows = await customerInvoices(this.prisma, q, true);
    } else if (key === "customer-invoices") {
      rows = await customerInvoices(this.prisma, q);
    } else if (key === "voucher-activity") {
      rows = await voucherActivity(this.prisma, q);
    } else if (key === "airline-ledger") {
      rows = await airlineLedger(this.prisma, q);
    } else if (key === "monthly-profit-loss") {
      rows = await monthlyProfitLoss(this.prisma, q);
    } else if (key === "balance-sheet") {
      rows = await balanceSheet(this.prisma, q);
    } else if (["daily-cash-flow", "daily-bank-flow"].includes(key)) {
      rows = await dailyControlFlow(this.prisma, key, q);
    } else if (["head-wise-trial-balance", "period-trial-balance"].includes(key)) {
      rows = await periodTrialBalance(this.prisma, key, q);
    } else if (["account-ledger", "customer-ledger", "supplier-ledger"].includes(key)) {
      rows = await accountLedger(this.prisma, q, key);
    } else if (key === "upcoming-flights" || key === "nearby-transport") {
      rows = await upcomingServices(this.prisma, key, q);
    } else if (key.startsWith("ksa-") || key.startsWith("makkah-") || key.startsWith("madinah-")) {
      rows = await this.ksa(key, q);
    } else if (key === "occ-makkah" || key === "occ-madinah") {
      rows = await this.occupancySummary(key === "occ-makkah" ? "Makkah" : "Madinah", q);
    } else if (key.startsWith("hotel-")) {
      rows = await this.occupancyDetail(key, q);
    } else if (key === "approval-booking") {
      rows = await this.approvalBooking(q);
    } else if (key === "approval-pax") {
      rows = await this.approvalPax(q);
    } else if (key === "daily-sale") {
      rows = await this.dailySale(q);
    } else if (key === "receivables") {
      rows = await this.receivables();
    } else if (key === "receivables-summary") {
      const detail = await this.receivables();
      const amount = detail.reduce((s, r) => s.plus(String(r.debit || 0)), new Prisma.Decimal(0)).toFixed(2);
      rows = [{ status: "Open", parties: detail.length, debit: amount }];
    } else if (key === "trial-balance") {
      const tb = await this.accounting.trialBalance(q.to ? new Date(q.to) : undefined);
      rows = tb.rows.map((r) => ({ account: `${r.code} ${r.name}`, debit: r.debit, credit: r.credit }));
    } else if (key === "profit-loss") {
      const from = q.from ? new Date(q.from) : new Date(new Date().getFullYear(), 0, 1);
      const to = q.to ? new Date(q.to) : new Date();
      const pl = await this.accounting.profitLoss(from, to);
      rows = pl.rows.map((r) => ({ account: `${r.code} ${r.name}`, debit: r.type === "EXPENSE" ? r.amount : 0, credit: r.type === "REVENUE" ? r.amount : 0 }));
    }
    const totals = { debit: "0.00", credit: "0.00", sale: "0.00", rooms: 0, pax: 0, count: 0 };
    for (const r of rows) {
      totals.debit = new Prisma.Decimal(totals.debit).plus(String(r.debit ?? 0)).toFixed(2);
      totals.credit = new Prisma.Decimal(totals.credit).plus(String(r.credit ?? 0)).toFixed(2);
      if (!["balance-sheet", "monthly-profit-loss"].includes(key)) totals.sale = new Prisma.Decimal(totals.sale).plus(String(r.sale ?? r.amount ?? 0)).toFixed(2);
      totals.rooms += Number(r.rooms || 0);
      totals.pax += Number(r.pax || 0);
      totals.count += ["account-ledger","customer-ledger","supplier-ledger"].includes(key) && q.view === "summary" ? Number(r.vouchers || 0) : Number(r.count || r.bookings || 1);
    }
    if (isCsv && rows.length > maxPageSize) throw new BadRequestException("Export exceeds 50000 rows; narrow the report filters");
    const start = (page - 1) * pageSize;
    const positionDifference = key === "balance-sheet" ? String(rows.find(row => row.section === "SUMMARY" && row.account === "Difference")?.amount) : undefined;
    return {
      key,
      dateBasis: foreignControlKeys.includes(key) ? foreignControlBasis : key.startsWith("foreign-") ? foreignReportBasis : key === "consultant-activity" ? consultantActivityBasis : key === "gds-tickets" ? ticketSalesBasis : key === "recovery" ? recoveryReportBasis : key === "customer-invoices" ? customerInvoicesBasis : key === "voucher-activity" ? voucherActivityBasis : key === "airline-ledger" ? airlineLedgerBasis : key === "monthly-profit-loss" ? monthlyProfitLossBasis : financialReportBasis[key] ?? (["head-wise-trial-balance", "period-trial-balance"].includes(key) ? "Posted ledger through the selected UTC end day, including reversals; opening and closing use debit minus credit" : key.endsWith("-ledger") ? "Posted ledger dates (UTC), including reversals; opening and closing use debit minus credit. Section summaries group the selected posted PKR lines by recorded module and journal type, count distinct journals (not line rows), and show section-order balances, not chronological movements. Opening/closing rows carry balances only; their debit, credit and voucher counts are zero. Detailed view adds current recorded source metadata without splitting or multiplying ledger lines. Travel date is recorded ticket departure, hotel check-in, transport trip or package departure; invoice dates are never assumed to be travel dates. Missing sources are explicit." : key === "upcoming-flights" ? "Ticket departure (UTC); issued ticket records, not distinct flights" : key === "nearby-transport" ? "Trip date (UTC); supplied trip time has no assumed timezone" : key.startsWith("approval-") ? "booking.createdAt (UTC)" : undefined),
      total: rows.length,
      page,
      pageSize,
      totals,
      check: { ...totals, tbBalanced: new Prisma.Decimal(totals.debit).equals(totals.credit), ...(positionDifference === undefined ? {} : { positionDifference, positionBalanced: new Prisma.Decimal(positionDifference).isZero() }) },
      rows: rows.slice(start, start + pageSize),
    };
  }

  private async stayRows() {
    const segs = await this.prisma.hotelStaySegment.findMany({
      where: { booking: { cancelledAt: null } },
      include: {
        hotel: true,
        booking: { include: { customer: true } },
        rooms: { include: { pax: true } },
      },
    });
    const segRows = segs.map((s) => ({
      city: cityKey(s.hotel.city, s.hotel.name),
      hotel: s.hotel.name,
      hotelId: s.hotelId,
      checkIn: s.checkIn,
      checkOut: s.checkOut,
      nights: s.nights,
      rooms: s.rooms.length || 1,
      pax: s.rooms.reduce((n, r) => n + r.pax.length, 0),
      roomTypes: s.rooms.map((r) => r.roomTypeId || "Room"),
      sale: s.rooms.reduce((n, r) => n.plus(r.sellingPrice), new Prisma.Decimal(0)).toFixed(2),
      ref: s.booking.bookingNumber,
      customer: s.booking.customer?.fullName || "",
      customerId: s.booking.customerId,
      passengers: s.rooms.flatMap((r) => r.pax.map((p) => p.passengerId)).join(", "),
      status: s.status,
    }));
    const segBookingIds = [...new Set(segs.map((s) => s.bookingId))];
    const books = await this.prisma.hotelBooking.findMany({
      where: {
        cancelledAt: null,
        ...(segBookingIds.length ? { id: { notIn: segBookingIds } } : {}),
      },
      include: { hotel: true, customer: true },
    });
    const legacyRows = books.map((b) => ({
      city: cityKey(b.hotel.city, b.hotel.name),
      hotel: b.hotel.name,
      hotelId: b.hotelId,
      checkIn: b.checkIn,
      checkOut: b.checkOut,
      nights: b.nights,
      rooms: b.rooms,
      pax: 0,
      roomTypes: [b.roomTypeId || "Room"],
      sale: new Prisma.Decimal(b.net ?? b.sellingPrice).toFixed(2),
      ref: b.bookingNumber,
      customer: b.customer?.fullName || "",
      customerId: b.customerId,
      passengers: "",
      status: b.status,
    }));
    return [...segRows, ...legacyRows];
  }

  private async ksa(key: string, q: Record<string, string>) {
    const filters = serviceReportFilters(q);
    const rows: Record<string, unknown>[] = [];
    if (key === "ksa-arrival" || key === "ksa-departure") {
      const umrah = await this.prisma.umrahBooking.findMany({
        include: { customer: true, passengers: true },
      });
      umrah.forEach((u) => {
        if (!matchesServiceFilters(u, filters)) return;
        const d = key === "ksa-arrival" ? u.departureDate : u.returnDate;
        if (!inRange(d, q.from, q.to)) return;
        if (q.customerId && u.customerId !== q.customerId) return;
        rows.push({
          date: d?.toISOString().slice(0, 10),
          reference: u.bookingNumber,
          customer: u.customer.fullName,
          pax: u.passengers.length,
          hotel: "",
          city: key === "ksa-arrival" ? "Arrival" : "Departure",
          module: "UMRAH",
          status: u.status,
        });
      });
    }
    const stays = await this.stayRows();
    stays.forEach((s) => {
      if (!matchesServiceFilters(s, filters)) return;
      let d: Date | null = null;
      if (key === "ksa-arrival") d = s.checkIn;
      else if (key === "ksa-departure") d = s.checkOut;
      else if (key === "makkah-checkin" && s.city === "Makkah") d = s.checkIn;
      else if (key === "makkah-checkout" && s.city === "Makkah") d = s.checkOut;
      else if (key === "madinah-checkin" && s.city === "Madinah") d = s.checkIn;
      else if (key === "madinah-checkout" && s.city === "Madinah") d = s.checkOut;
      if (!d) return;
      if (!inRange(d, q.from, q.to)) return;
      if (q.hotel && q.hotel !== "all" && s.hotel !== q.hotel) return;
      rows.push({
        date: d.toISOString().slice(0, 10),
        reference: s.ref,
        customer: s.customer,
        pax: s.pax,
        hotel: s.hotel,
        city: s.city,
        rooms: s.rooms,
        module: "RESERVATION",
        status: s.status,
      });
    });
    return rows;
  }

  private async occupancySummary(city: string, q: Record<string, string>) {
    const filters = serviceReportFilters(q);
    const map: Record<string, { hotel: string; city: string; bookings: number; rooms: number; pax: number; nights: number }> = {};
    (await this.stayRows()).forEach((s) => {
      if (!matchesServiceFilters(s, filters)) return;
      if (s.city !== city) return;
      if (q.hotel && q.hotel !== "all" && s.hotel !== q.hotel) return;
      if (q.from && s.checkOut.toISOString().slice(0, 10) < q.from) return;
      if (q.to && s.checkIn.toISOString().slice(0, 10) > q.to) return;
      if (!map[s.hotel]) map[s.hotel] = { hotel: s.hotel, city, bookings: 0, rooms: 0, pax: 0, nights: 0 };
      map[s.hotel].bookings += 1;
      map[s.hotel].rooms += s.rooms;
      map[s.hotel].pax += s.pax;
      map[s.hotel].nights += s.nights * Math.max(s.rooms, 1);
    });
    return Object.values(map);
  }

  private async occupancyDetail(key: string, q: Record<string, string>) {
    const filters = serviceReportFilters(q);
    const stays = (await this.stayRows()).filter((s) => {
      if (!matchesServiceFilters(s, filters)) return false;
      if (q.hotel && q.hotel !== "all" && s.hotel !== q.hotel) return false;
      if (q.from && s.checkOut.toISOString().slice(0, 10) < q.from) return false;
      if (q.to && s.checkIn.toISOString().slice(0, 10) > q.to) return false;
      return true;
    });
    if (key === "hotel-detail-2") {
      const by: Record<string, { date: string; hotel: string; rooms: number; pax: number }> = {};
      stays.forEach((s) => {
        const a = new Date(s.checkIn);
        const b = new Date(s.checkOut);
        for (let t = new Date(a); t < b; t = new Date(t.getTime() + 86400000)) {
          const d = t.toISOString().slice(0, 10);
          if (q.from && d < q.from) continue;
          if (q.to && d > q.to) continue;
          const k = `${s.hotelId || s.hotel}_${d}`;
          if (!by[k]) by[k] = { date: d, hotel: s.hotel, rooms: 0, pax: 0 };
          by[k].rooms += s.rooms;
          by[k].pax += s.pax;
        }
      });
      return Object.values(by);
    }
    if (key === "hotel-detail-3") {
      const by: Record<string, { hotel: string; room_type: string; rooms: number; pax: number; sale: string }> = {};
      stays.forEach((s) => {
        const type = s.roomTypes[0] || "Room";
        const k = s.hotel + type;
        if (!by[k]) by[k] = { hotel: s.hotel, room_type: type, rooms: 0, pax: 0, sale: "0.00" };
        by[k].rooms += s.rooms;
        by[k].pax += s.pax;
        by[k].sale = new Prisma.Decimal(by[k].sale).plus(s.sale).toFixed(2);
      });
      return Object.values(by);
    }
    return stays.map((s) => ({
      reference: s.ref,
      hotel: s.hotel,
      city: s.city,
      customer: s.customer,
      passengers: key === "hotel-full" ? s.passengers : undefined,
      check_in: s.checkIn.toISOString().slice(0, 10),
      check_out: s.checkOut.toISOString().slice(0, 10),
      rooms: s.rooms,
      pax: s.pax,
      nights: s.nights,
      status: s.status,
    }));
  }

  private async approvalBooking(q: Record<string, string>) {
    const filters = serviceReportFilters({ status: q.status });
    const map: Record<string, { module: string; status: string; count: number; sale: string }> = {};
    const bump = (module: string, status: string, sale: string) => {
      if (!matchesServiceFilters({ status }, filters)) return;
      const k = module + status;
      if (!map[k]) map[k] = { module, status, count: 0, sale: "0.00" };
      map[k].count += 1;
      map[k].sale = new Prisma.Decimal(map[k].sale).plus(sale).toFixed(2);
    };
    const dateWhere = q.from || q.to ? {
      createdAt: {
        ...(q.from ? { gte: new Date(q.from) } : {}),
        ...(q.to ? { lte: new Date(q.to + (q.to.length === 10 ? "T23:59:59.999Z" : "")) } : {}),
      },
    } : {};
    const umrah = await this.prisma.umrahBooking.findMany({ where: dateWhere });
    umrah.forEach((u) => bump("UMRAH", u.status, String(u.net)));
    const hotels = await this.prisma.hotelBooking.findMany({ where: { cancelledAt: null, ...dateWhere } });
    hotels.forEach((h) => bump(h.kind === "STAR" ? "STAR" : "RESERVATION", h.status, String(h.net)));
    const tickets = await this.prisma.ticketSale.findMany({ where: dateWhere });
    tickets.forEach((t) => bump("TICKETS", t.status, String(t.net)));
    return Object.values(map);
  }

  private async approvalPax(q: Record<string, string>) {
    const filters = serviceReportFilters({ status: q.status });
    const dateWhere = q.from || q.to ? {
      createdAt: {
        ...(q.from ? { gte: new Date(q.from) } : {}),
        ...(q.to ? { lte: new Date(q.to + (q.to.length === 10 ? "T23:59:59.999Z" : "")) } : {}),
      },
    } : {};
    const passengers = await this.prisma.umrahBookingPassenger.findMany({
      where: dateWhere.createdAt ? { booking: dateWhere } : undefined,
      include: { booking: true, passenger: true },
    });
    const map: Record<string, { status: string; count: number }> = {};
    passengers.forEach((p) => {
      const st = p.booking.status;
      if (!matchesServiceFilters({ status: st }, filters)) return;
      if (!map[st]) map[st] = { status: st, count: 0 };
      map[st].count += 1;
    });
    return Object.values(map);
  }

  private async dailySale(q: Record<string, string>) {
    const rows = await this.prisma.$queryRaw<{ date: string; count: number; sale: string; cost: string; paid: string }[]>`
      WITH sales AS (
        SELECT coalesce("departureDate", "createdAt")::date AS day, net AS sale, cost, paid FROM "UmrahBooking"
        UNION ALL SELECT "createdAt"::date, net, cost, "paidAmount" FROM "TicketSale"
        UNION ALL SELECT "checkIn"::date, net, cost, paid FROM "HotelBooking" WHERE "cancelledAt" IS NULL
        UNION ALL SELECT coalesce("tripDate", "createdAt")::date, "sellingPrice", cost, paid FROM "TransportBooking"
        UNION ALL SELECT "createdAt"::date, "sellingPrice", cost, paid FROM "StarBooking"
      )
      SELECT day::text AS date, count(*)::int AS count, sum(sale)::text AS sale, sum(cost)::text AS cost, sum(paid)::text AS paid
      FROM sales WHERE (${q.from || null}::date IS NULL OR day >= ${q.from || null}::date)
        AND (${q.to || null}::date IS NULL OR day <= ${q.to || null}::date)
      GROUP BY day ORDER BY day
    `;
    return rows.map(row => ({ ...row, sale: new Prisma.Decimal(row.sale).toFixed(2), cost: new Prisma.Decimal(row.cost).toFixed(2), paid: new Prisma.Decimal(row.paid).toFixed(2), profit: new Prisma.Decimal(row.sale).minus(row.cost).toFixed(2) }));
  }

  private async receivables() {
    const posted = await this.accounting.arAp("customer");
    if (posted.length) {
      const ids = posted.map((p) => p.partyId).filter((id) => id !== "unknown");
      const customers = await this.prisma.customer.findMany({ where: { id: { in: ids } } });
      const names = Object.fromEntries(customers.map((c) => [c.id, c.fullName]));
      return posted.map((p) => ({ party: names[p.partyId] || p.partyId, debit: p.balance, count: 1, clientId: p.partyId }));
    }
    // A settled or empty posted ledger must not resurrect operational estimates.
    return [];
  }
}
