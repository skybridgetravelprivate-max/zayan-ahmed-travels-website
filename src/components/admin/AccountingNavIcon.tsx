export function AccountingNavIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    home: "M3 11 12 3l9 8M5 10v11h5v-7h4v7h5V10",
    accounts: "M8 5H5v16h14V5h-3M9 3h6v4H9zM8 12h8M8 16h6",
    chart: "M3 4h18v16H3zM3 9h18M8 9v11M11 13h7M11 16h7",
    document: "M6 2h8l5 5v15H6zM14 2v6h5M9 12h7M9 15h7M9 18h5",
    invoices: "M8 3h12v15H8zM4 7v15h12M11 7h6M11 11h6M11 15h4",
    cash: "M2 5h20v14H2zM2 9a4 4 0 0 0 4-4M18 5a4 4 0 0 0 4 4M2 15a4 4 0 0 1 4 4M18 19a4 4 0 0 1 4-4M12 8v8M10 10h3a1 1 0 0 1 0 2h-2a1 1 0 0 0 0 2h3",
    bank: "M2 9 12 3l10 6M3 9h18M5 12v7M10 12v7M15 12v7M20 12v7M2 22h20M2 19h20",
    report: "M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7M2 22h20",
    ticket: "m3 16 7-5V4a2 2 0 0 1 4 0v7l7 5v2l-7-2v4l2 2H8l2-2v-4l-7 2z",
    hotel: "M3 21V3h12v18M15 10h6v11M6 6h2M10 6h2M6 10h2M10 10h2M6 14h2M10 14h2M18 14h1M18 18h1M8 21v-4h3v4",
    visa: "M5 3h14v18H5zM8 7h8M8 11h5M10 16a2 2 0 1 0 4 0 2 2 0 0 0-4 0",
    transport: "M4 15V9l2-5h12l2 5v6M3 10h18v8H3zM6 18v3M18 18v3M6 14h2M16 14h2",
    package: "M3 21V11h18v10M6 11V8a6 6 0 0 1 12 0v3M12 1v2M9 21v-5a3 3 0 0 1 6 0v5M1 21h22",
    user: "M8 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0M4 22v-4a8 8 0 0 1 16 0v4",
    users: "M7 8a4 4 0 1 0 8 0 4 4 0 0 0-8 0M2 22v-4a7 7 0 0 1 14 0v4M18 4a4 4 0 0 1 0 8M19 15a5 5 0 0 1 3 5v2",
    company: "M3 22V3h12v19M15 10h6v12M6 7h2M10 7h2M6 11h2M10 11h2M6 15h2M10 15h2M7 22v-4h4v4",
    key: "M14 9a5 5 0 1 0 0 .1M10 13 2 21M5 18l2 2M8 15l2 2",
    logout: "M10 3H4v18h6M9 12h13M17 7l5 5-5 5",
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" className="accounting-nav-icon" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name] || paths.document}/></svg>;
}
