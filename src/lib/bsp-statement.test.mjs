import test from "node:test";
import assert from "node:assert/strict";
import { csvRows, compareBspStatement, comparisonCsv } from "./bsp-statement.cjs";
const statement = rows => "ticket,currency,buying\r\n" + rows.join("\r\n");
const crm = rows => "ticket,currency,buying,status\r\n" + rows.join("\r\n");

test("exact cents, formatted ticket numbers and large values match without floating point", () => {
  const result = compareBspStatement(statement(["123-1234567890,PKR,9999999999999999.99", "1231234567891,USD,0.30"]), crm(["1231234567890,PKR,9999999999999999.98,ISSUED", "1231234567891,USD,0.3,ISSUED"]));
  assert.equal(result[0].difference, "0.01"); assert.equal(result[0].status, "AMOUNT_DIFFERENCE"); assert.equal(result[1].status, "MATCHED");
});
test("currency boundaries, absent records, duplicates and refund status require review", () => {
  const result = compareBspStatement(statement(["1231234567890,USD,1", "1231234567891,PKR,2", "1231234567891,PKR,2", "1231234567892,PKR,3", "1231234567893,PKR,4"]), crm(["1231234567890,PKR,1,ISSUED", "1231234567891,PKR,2,ISSUED", "1231234567892,PKR,3,REFUNDED", "1231234567893,PKR,4,ISSUED", "1231234567893,PKR,4,ISSUED", "Unnumbered ticket,PKR,5,ISSUED"]));
  assert.equal(result.filter(r => r.status === "MATCHED").length, 0);
  assert.equal(result.filter(r => r.status === "DUPLICATE_REVIEW").length, 2);
  for (const status of ["ONLY_IN_STATEMENT", "ONLY_IN_CRM", "CRM_STATUS_REVIEW", "CRM_ID_REVIEW"]) assert.ok(result.some(r => r.status === status));
});
test("malformed files fail completely, including unsupported amounts and headers", () => {
  for (const text of ["", "ticket,currency,currency\n1,PKR,1", "ticket,currency,buying,extra\n1,PKR,1,a", 'ticket,currency,buying\n"1231234567890,PKR,1', 'ticket,currency,buying\n"1231234567890"x,PKR,1', "ticket,currency,buying\n1231234567890,PKR", statement(["123,PKR,1"])]) assert.throws(() => compareBspStatement(text, ""));
  for (const value of ["-1", "1e2", "1.001", "+1", "=1+1", "01", "NaN", "10000000000000000"]) assert.throws(() => compareBspStatement(statement([`1231234567890,PKR,${value}`]), ""));
});
test("BOM, escaped cells and embedded newlines parse; empty CRM and full exports are supported", () => {
  assert.deepEqual(csvRows('\uFEFFa,b\r\n"x,y","z\n""quoted"""\r\n'), [["a", "b"], ["x,y", 'z\n"quoted"']]);
  assert.equal(compareBspStatement(statement(["1231234567890,PKR,1"]), "")[0].status, "ONLY_IN_STATEMENT");
  const rows = Array.from({ length: 205 }, (_, i) => `${1231234567890n + BigInt(i)},PKR,0.10`);
  const result = compareBspStatement(statement(rows), crm(rows.map(row => row + ",ISSUED")));
  assert.equal(result.length, 205); assert.ok(result.every(r => r.status === "MATCHED"));
});
test("size bounds and exported spreadsheet formulas are guarded", () => {
  assert.throws(() => csvRows("x".repeat(10 * 1024 * 1024 + 1)));
  assert.throws(() => csvRows("a\n" + "1\n".repeat(50001)));
  assert.throws(() => csvRows("a\n" + "x".repeat(20001)));
  const result = compareBspStatement(statement(["1231234567890,PKR,1"]), crm(['"=DANGEROUS()",PKR,1,ISSUED', "1231234567890,PKR,2,ISSUED"]));
  const csv = comparisonCsv(result);
  assert.match(csv, /'=DANGEROUS/); assert.match(csv, /'-1.00/);
});
