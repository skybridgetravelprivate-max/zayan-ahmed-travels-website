"use client";
import { useEffect, useState, type ReactNode } from "react";
import {StudioQueryView} from "./StudioQueryView";
import {useStudioBuilders} from "./useStudioBuilders";
import type {DashboardBlock} from "../../../backend/packages/config/studio-builders.cjs";
import { AccountingNavIcon } from "./AccountingNavIcon";

type Item = { id: string; label: string; href: string };
type Preview = Record<string, string | number>;
type Overview = { basis: { currency: string; contractVersion: number }; cards: Record<string, string>; postedSalesByService: Record<string, string>; cashMovement: { receipts: string; payments: string }; previews: Record<string, Preview[]>; previewBasis: string; previewFromUTC: string; previewToUTC: string };
const sales = [["hotel", "Hotel"], ["visa", "Visa"], ["transport", "Transport"], ["ticket", "Ticket"], ["packages", "Packages"], ["others", "Invoice/Others"]];
const safeLink = (href: unknown): href is string => typeof href === "string" && /^\/admin\/(manage\/[a-z-]+\?record=[A-Za-z0-9_-]{1,80}|reports\?report=account-ledger&accountId=[A-Za-z0-9_-]{1,80})$/.test(href);
const money = (value: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

function Lookup({ kind, title, button }: { kind: string; title: string; button: string }) {
  const [query, setQuery] = useState(""), [items, setItems] = useState<Item[]>([]), [selected, setSelected] = useState(""), [error, setError] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/v1/dashboard/lookup?${new URLSearchParams({ kind, q: query })}`, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: abort.signal }).then(async response => {
        if (!response.ok) throw new Error(); const data = await response.json();
        if (!Array.isArray(data) || data.length > 20 || data.some(row => typeof row.id !== "string" || typeof row.label !== "string" || !safeLink(row.href))) throw new Error();
        setItems(data); setError(false);
      }).catch(() => { if (!abort.signal.aborted) { setError(true); setItems([]); } });
    }, 250);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query, kind]);
  const target = items.find(item => item.id === selected);
  return <section className="accounting-lookup"><h3>{title}</h3><label className="sr-only" htmlFor={`lookup-search-${kind}`}>Search {title}</label><input id={`lookup-search-${kind}`} type="search" maxLength={80} placeholder={`Search ${title.toLowerCase()}`} value={query} onChange={event => { setQuery(event.target.value); setSelected(""); setItems([]); }} /><label className="sr-only" htmlFor={`lookup-select-${kind}`}>Select {title}</label><select id={`lookup-select-${kind}`} value={selected} onChange={event => setSelected(event.target.value)}><option value="">Select {title.toLowerCase()}</option>{items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>{target ? <a className="accounting-action-button" href={target.href}>{button}</a> : <button className="accounting-action-button" disabled>{button}</button>}{error && <p role="alert">Lookup unavailable. Change the search to retry.</p>}</section>;
}

export function AccountingDashboard({ activity, quick, isSuperAdmin }: { activity: ReactNode; quick: ReactNode; isSuperAdmin: boolean }) {
  const studio=useStudioBuilders(isSuperAdmin||!!activity);
  const [{today,from}]=useState(()=>{const now=Date.now();return {today:new Date(now).toISOString().slice(0,10),from:new Date(now-29*86400000).toISOString().slice(0,10)};});
  const [overview, setOverview] = useState<Overview | null>(null), [error, setError] = useState(false), [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!isSuperAdmin) return;
    const abort = new AbortController();
    fetch("/api/v1/dashboard/reference-overview", { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]) }).then(async response => {
      if (!response.ok) throw new Error(); const data = await response.json();
      const valid = (value: unknown) => typeof value === "string" && /^-?\d{1,30}\.\d{2}$/.test(value);
      if (data.basis?.currency !== "PKR" || data.basis?.contractVersion !== 2 || !["cashBalance", "bankBalance", "totalReceivable", "totalPayable", "totalSales", "monthlyProfit"].every(key => valid(data.cards?.[key])) || !sales.every(([key]) => valid(data.postedSalesByService?.[key])) || !valid(data.cashMovement?.receipts) || !valid(data.cashMovement?.payments) || typeof data.previewBasis !== "string" || ![data.previewFromUTC, data.previewToUTC].every(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) || !["activity", "flights", "checkIns", "checkOuts"].every(key => Array.isArray(data.previews?.[key]) && data.previews[key].length <= 5 && data.previews[key].every((row: Preview) => safeLink(row.href)))) throw new Error();
      setOverview(data); setError(false);
    }).catch(() => { if (!abort.signal.aborted) { setError(true); setOverview(null); } });
    return () => abort.abort();
  }, [isSuperAdmin, revision]);
  const previewDefinitions = [
    { key: "activity", title: "Today's Activity", report: "voucher-activity", columns: ["reference", "date", "debit", "credit"] },
    { key: "flights", title: "Upcoming Flights", report: "upcoming-flights", columns: ["reference", "date", "travel"] },
    { key: "checkIns", title: "Upcoming Check-In", report: "ksa-arrival", columns: ["date", "hotel", "pax"] },
    { key: "checkOuts", title: "Upcoming Check-Out", report: "ksa-departure", columns: ["date", "hotel", "pax"] },
  ];
  const blocks:Record<DashboardBlock,ReactNode>={overview:(<div className="accounting-dashboard-top">{activity && <div className="accounting-overview-card">{activity}</div>}<div className="accounting-overview-card">{isSuperAdmin && <section className="accounting-today-sales"><h2><AccountingNavIcon name="cash" />Today&apos;s Sales</h2><p className="accounting-basis">Posted PKR revenue by account, including reversals and manual entries; company-calendar today.</p>{overview ? <><dl>{sales.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>PKR {money(overview.postedSalesByService[key])}</dd></div>)}</dl><div className="accounting-grand-total"><span>Grand Total</span><strong>PKR {money(overview.cards.totalSales)}</strong></div></> : <p role="status">{error ? "Today's revenue is unavailable." : "Loading posted revenue…"}</p>}</section>}{quick}</div></div>),balances:isSuperAdmin&&(<section className="accounting-overview-card accounting-financial-overview"><h2>Financial Overview</h2><div className="accounting-lookup-grid"><Lookup kind="account" title="Account Lookup" button="View Ledger"/><Lookup kind="voucher" title="Voucher Search" button="View Voucher"/></div><p className="accounting-basis">PKR posted control ledger, including reversals. Voucher search finds journal vouchers. Unposted account-master openings are excluded.</p>{overview ? <><div className="accounting-cash-cards">{[["Cash In Hand", overview.cards.cashBalance, "cash"], ["Today Cash Receivings", overview.cashMovement.receipts, "in"], ["Today Cash Payments", overview.cashMovement.payments, "out"]].map(([label, value, tone]) => <article className={`accounting-cash-card accounting-cash-${tone}`} key={label}><AccountingNavIcon name={tone === "cash" ? "cash" : "document"}/><h3>{label}</h3><p>{money(value)}</p></article>)}</div><dl className="accounting-secondary-balances">{[["Bank balance", "bankBalance"], ["Customer receivables", "totalReceivable"], ["Supplier payables", "totalPayable"], ["Today's posted profit/loss", "monthlyProfit"]].map(([label, key]) => <div key={key}><dt>{label}</dt><dd>{money(overview.cards[key])}</dd></div>)}</dl></> : <p role="status">{error ? "Financial overview unavailable." : "Loading posted financial balances…"}</p>}{error && <button className="accounting-action-button" onClick={() => { setError(false); setRevision(v => v + 1); }}>Retry financial overview</button>}</section>),vouchers:isSuperAdmin&&(<section className="accounting-overview-card"><h2>Voucher Quick Access</h2><div className="accounting-voucher-access">{[["ticket", "Ticket Voucher"], ["hotel", "Hotel Voucher"], ["visa", "Visa Voucher"], ["invoice", "Invoice Voucher"]].map(([kind, title]) => <Lookup key={kind} kind={kind} title={title} button="View Details"/>)}</div></section>),previews:isSuperAdmin&&overview&&(<><p className="accounting-basis">{overview.previewBasis}</p><div className="accounting-preview-grid">{previewDefinitions.map(definition => <section key={definition.key} className="accounting-overview-card"><h2>{definition.title}</h2><div className="overflow-x-auto"><table><thead><tr>{definition.columns.map(key => <th key={key}>{key === "reference" ? "Vou#" : key === "date" ? "Date (UTC)" : key}</th>)}</tr></thead><tbody>{overview.previews[definition.key].length ? overview.previews[definition.key].map((row, index) => <tr key={index}>{definition.columns.map((key, i) => <td key={key}>{i === 0 ? <a href={String(row.href)}>{String(row[key] ?? "—").slice(0, 100)}</a> : String(row[key] ?? "—").slice(0, 100)}</td>)}</tr>) : <tr><td colSpan={definition.columns.length}>No matching records</td></tr>}</tbody></table></div><a className="accounting-preview-link" href={`/admin/reports?report=${definition.report}`}>View All</a></section>)}</div></>)};
  return <div className="accounting-dashboard">{studio.config.dashboard.order.filter(key=>!studio.config.dashboard.hidden.includes(key)).map(key=><div className="contents" data-dashboard-block={key} key={key}>{blocks[key]}</div>)}{isSuperAdmin&&studio.config.modules?.dashboardCharts!==false&&studio.config.reports.filter(r=>r.chart?.dashboard).map(r=><StudioQueryView key={r.id} id={r.id} automatic query={new URLSearchParams({from,to:today}).toString()}/>)}</div>;
}
