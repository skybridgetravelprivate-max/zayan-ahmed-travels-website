"use strict";

const MAX_ROWS = 50000;
const MAX_CHARS = 10 * 1024 * 1024;

/** Bounded RFC4180 parser. Malformed input must never become a partial comparison. */
function csvRows(source) {
  if (typeof source !== "string" || source.length > MAX_CHARS) throw new Error("CSV exceeds the 10 MB text limit.");
  const text = source.replace(/^\uFEFF/, "");
  if (!text.trim()) return [];
  const rows = []; let row = [], field = "", quoted = false, closed = false;
  const pushField = () => { row.push(field); field = ""; closed = false; if (row.length > 40) throw new Error("CSV has too many columns."); };
  const pushRow = () => { pushField(); rows.push(row); row = []; if (rows.length > MAX_ROWS + 1) throw new Error("CSV exceeds 50000 data rows."); };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; closed = true; } }
      else field += char;
    } else if (char === ",") pushField();
    else if (char === "\n" || char === "\r") { if (char === "\r" && text[i + 1] === "\n") i++; pushRow(); }
    else if (char === '"' && !field && !closed) quoted = true;
    else { if (closed || char === '"') throw new Error("CSV contains malformed quotes."); field += char; }
    if (field.length > 20000) throw new Error("CSV cell exceeds the text limit.");
  }
  if (quoted) throw new Error("CSV contains an unclosed quoted cell.");
  if (field || row.length || closed) pushRow();
  return rows;
}

function records(text, required, strict = false) {
  const rows = csvRows(text);
  if (!rows.length) return [];
  const headers = rows.shift().map(cell => cell.trim());
  if (new Set(headers).size !== headers.length || required.some(key => !headers.includes(key)) || (strict && headers.length !== required.length)) throw new Error(`CSV headers must include ${required.join(",")}${strict ? " only" : ""}.`);
  return rows.map((row, index) => {
    if (row.length !== headers.length) throw new Error(`CSV row ${index + 2} has the wrong number of cells.`);
    return Object.fromEntries(headers.map((key, column) => [key, row[column].trim()]));
  });
}

function money(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(value)) throw new Error("Buying amounts must be non-negative decimal numbers with at most two decimal places; no grouping or formulas.");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}
function fixed(cents) { const negative = cents < 0n; const n = negative ? -cents : cents; return `${negative ? "-" : ""}${n / 100n}.${String(n % 100n).padStart(2, "0")}`; }
function ticketKey(value) { const key = value.replace(/[ -]/g, ""); return /^\d{13}$/.test(key) ? key : null; }

/** Compares gross source buying amounts only. Never infers fees, net remittance or provider confirmation. */
function compareBspStatement(statementCsv, crmCsv) {
  const statement = records(statementCsv, ["ticket", "currency", "buying"], true);
  if (!statement.length) throw new Error("Statement must contain at least one data row.");
  const crm = records(crmCsv, ["ticket", "currency", "buying", "status"]);
  const groups = new Map(); const output = [];
  for (const [side, rows] of [["statement", statement], ["crm", crm]]) {
    for (const row of rows) {
      if (!/^[A-Z]{3}$/.test(row.currency)) throw new Error("Every row needs an uppercase three-letter currency.");
      const amount = money(row.buying), ticket = ticketKey(row.ticket);
      if (!ticket) {
        if (side === "statement") throw new Error("Statement tickets must have 13 digits; spaces and hyphens are allowed.");
        output.push({ ticket: row.ticket, currency: row.currency, status: "CRM_ID_REVIEW", statementBuying: "", crmBuying: fixed(amount), difference: "", statementRows: 0, crmRows: 1 });
        continue;
      }
      const key = `${ticket}:${row.currency}`;
      if (!groups.has(key)) groups.set(key, { ticket, currency: row.currency, statement: [], crm: [] });
      groups.get(key)[side].push({ ...row, amount });
    }
  }
  for (const group of groups.values()) {
    const s = group.statement, c = group.crm;
    const status = s.length > 1 || c.length > 1 ? "DUPLICATE_REVIEW" : !s.length ? "ONLY_IN_CRM" : !c.length ? "ONLY_IN_STATEMENT" : c[0].status !== "ISSUED" ? "CRM_STATUS_REVIEW" : s[0].amount !== c[0].amount ? "AMOUNT_DIFFERENCE" : "MATCHED";
    output.push({ ticket: group.ticket, currency: group.currency, status, statementBuying: s.length === 1 ? fixed(s[0].amount) : "", crmBuying: c.length === 1 ? fixed(c[0].amount) : "", difference: s.length === 1 && c.length === 1 ? fixed(s[0].amount - c[0].amount) : "", statementRows: s.length, crmRows: c.length });
  }
  return output.sort((a, b) => a.ticket.localeCompare(b.ticket) || a.currency.localeCompare(b.currency));
}

function comparisonCsv(rows) {
  const keys = ["ticket", "currency", "status", "statementBuying", "crmBuying", "difference", "statementRows", "crmRows"];
  const cell = value => { let text = String(value ?? ""); if (/^[\s]*[=+@-]/.test(text)) text = "'" + text; return `"${text.replaceAll('"', '""')}"`; };
  return [keys.map(cell).join(","), ...rows.map(row => keys.map(key => cell(row[key])).join(","))].join("\r\n");
}

module.exports = { csvRows, compareBspStatement, comparisonCsv };
