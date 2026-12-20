/* global require, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports -- Node's CommonJS test runner loads the shared browser pattern contracts. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const ts = require("typescript");
const { htmlPatterns } = require("./html-patterns.cjs");
const accepts = (pattern, value) => new RegExp(`^(?:${pattern})$`, "v").test(value);

test("rendered partial amount and ROE patterns accept exact decimals without accepting separators or exponent notation", () => {
  const source=ts.createSourceFile("ForeignPartialForm.tsx",readFileSync(resolve(__dirname,"../components/admin/ForeignPartialForm.tsx"),"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),patterns=[];
  const visit=node=>{if(ts.isJsxAttribute(node)&&node.name.text==="pattern"&&ts.isStringLiteral(node.initializer))patterns.push(node.initializer.text);ts.forEachChild(node,visit);};visit(source);
  assert.equal(patterns.length,2);const [amount,rate]=patterns;
  for (const value of ["4", "4.00", "0.01", "1234567890123456.99"]) assert.ok(accepts(amount, value), value);
  for (const value of ["75", "75.12345678", "0.00000001", "999999999.99999999"]) assert.ok(accepts(rate, value), value);
  for (const value of ["", "-4", "4.001", "4,00", "4e2", "4\\.00", "12345678901234567"]) assert.equal(accepts(amount, value), false, value);
  for (const value of ["-1", "1.123456789", "1234567890", "75\\.25", "1e4"]) assert.equal(accepts(rate, value), false, value);
});
test("Unicode-set patterns retain valid hyphenated statuses, usernames and page slugs", () => {
  for (const [key, good, bad] of [
    ["recordStatus", ["CONFIRMED", "CHECKED-IN", "IN PROGRESS"], ["BAD/STATUS", "A|B"]],
    ["username", ["user-1", "user_name", "user.name"], ["ab", "MixedCase", "user/name", "a".repeat(33)]],
    ["pageSlug", ["travel-guide", "a", "a".repeat(80)], ["-travel", "travel_guide", "a/b", "a".repeat(81)]],
  ]) {
    for (const value of good) assert.ok(accepts(htmlPatterns[key], value), `${key}: ${value}`);
    for (const value of bad) assert.equal(accepts(htmlPatterns[key], value), false, `${key}: ${value}`);
  }
});

test("rendered JSX patterns use the tested contracts and remaining literal patterns compile under HTML's v grammar", () => {
  const files = ["ForeignPartialForm.tsx", "AccountingReports.tsx", "ManagementWorkspace.tsx", "WebsiteWorkspace.tsx", "TicketPricingFields.tsx", "TicketVoucher.tsx"];
  const used = new Set();
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(resolve(__dirname, "../components/admin", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const verify = node => {
      if (ts.isStringLiteral(node)) { new RegExp(`^(?:${node.text})$`, "v"); return; }
      if (ts.isPropertyAccessExpression(node) && node.expression.getText(source) === "htmlPatterns") {
        assert.ok(Object.hasOwn(htmlPatterns, node.name.text)); used.add(node.name.text); return;
      }
      if (ts.isConditionalExpression(node)) { verify(node.whenTrue); verify(node.whenFalse); return; }
      assert.equal(node.getText(source), "undefined", `Untested HTML pattern in ${file}`);
    };
    const visit = node => {
      if (ts.isJsxAttribute(node) && node.name.getText(source) === "pattern") {
        assert.ok(node.initializer);
        verify(ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual([...used].sort(), Object.keys(htmlPatterns).sort());
});
