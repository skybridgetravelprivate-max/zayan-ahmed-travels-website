import { canonicalMoney } from "./staff-management";
import { flightItineraryPayload } from "./flight-itinerary";
import { accountingModules } from "./accounting-workspace";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formPayload,
  displayValue,
  rowLabel,
  staffConflictMessage,
  formatRecordValue,
} from "./staff-management";
import { workflowsFor, STAFF_WORKFLOWS } from "./staff-workflows";

test("transport flight form serialization keeps trips separate and removed rows absent", () => {
  const form = new FormData();
  assert.equal(flightItineraryPayload(form, "flight_0_"), undefined);
  form.append("flight_0_key", "3");
  for (const [field, value] of Object.entries({ number: "SYN42", from: "ISB", to: "JED", departure: "2035-01-02T05:00", arrival: "2035-01-02T09:00" })) form.set(`flight_0_3_${field}`, value);
  form.set("flight_0_2_number", "Removed flight");
  form.append("flight_1_key", "3");
  form.set("flight_1_3_number", "Other trip");
  assert.deepEqual(flightItineraryPayload(form, "flight_0_"), [{ flightNumber: "SYN42", from: "ISB", to: "JED", departureAt: "2035-01-02T05:00Z", arrivalAt: "2035-01-02T09:00Z" }]);
});

test("accounting workspace retires unrelated modules without adding permissions or mutating the source catalogue", () => {
  const modules = [
    { key: "tickets", title: "Tickets", group: "Flights", canCreate: false, canEdit: false },
    { key: "leads", title: "Leads", group: "CRM", canCreate: true, canEdit: true },
    { key: "payroll", title: "Payroll", group: "HR", canCreate: true, canEdit: true },
    { key: "cms-pages", title: "Website", group: "Website", canCreate: true, canEdit: true },
    { key: "__proto__", title: "Invalid", group: "Invalid", canCreate: true, canEdit: true },
  ];
  const before = structuredClone(modules);
  const visible = accountingModules(modules);
  assert.deepEqual(visible.map(m => m.key), ["tickets"]);
  assert.equal(visible[0].title, "Full ticket vouchers");
  assert.equal(visible[0].canCreate, false);
  assert.equal(visible[0].canEdit, false);
  assert.deepEqual(modules, before);
  assert.deepEqual(accountingModules([]), []);
});

test("invoice records use the invoice number instead of their retry identity", () => {
  assert.equal(rowLabel({ id: "service-voucher-private-retry-id", invoiceNumber: "INV-2035-000001" }), "INV-2035-000001");
});

test("ticket creators cannot enter an initial payment without global finance authority", () => {
  const before = JSON.stringify(STAFF_WORKFLOWS.tickets);
  const staff = workflowsFor("tickets", false, ["ticket.create", "account.post"], false).find(w => w.key === "create")!;
  assert.ok(staff);
  assert.ok(staff.fields.some(f => f.name === "fare"));
  assert.ok(staff.fields.every(f => !["paidAmount", "paymentMethod"].includes(f.name)));
  assert.match(staff.caution!, /unpaid ticket/);
  const admin = workflowsFor("tickets", false, [], true).find(w => w.key === "create")!;
  assert.ok(admin.fields.some(f => f.name === "paidAmount"));
  assert.ok(admin.fields.some(f => f.name === "paymentMethod"));
  assert.equal(JSON.stringify(STAFF_WORKFLOWS.tickets), before);
});

test("accounting-review conflict has a fixed safe message; arbitrary server details are withheld", () => {
  assert.match(
    staffConflictMessage({
      code: "UMRAH_CANCELLATION_REVIEW_REQUIRED",
      message: "private fixture",
    }),
    /Cancellation requires accounting review/,
  );
  for (const body of [
    null,
    [],
    "private fixture",
    { message: "private fixture" },
    { code: "UNKNOWN", message: "private fixture" },
  ]) {
    assert.equal(
      staffConflictMessage(body),
      "The record changed or conflicts with an existing record. Reload and review before saving.",
    );
  }
});

test("form serialization sends only declared fields and preserves explicit clearing", () => {
  const form = new FormData();
  form.set("name", "Synthetic");
  form.set("email", "");
  form.set("admin", "true");
  const fields = [
    {
      name: "name",
      label: "Name",
      type: "String",
      nullable: false,
      required: true,
    },
    {
      name: "email",
      label: "Email",
      type: "String",
      nullable: true,
      required: false,
    },
  ];
  assert.deepEqual(formPayload(fields, form, false), {
    name: "Synthetic",
    email: null,
  });
  assert.deepEqual(formPayload(fields, form, true), { name: "Synthetic" });
});
test("display excludes nested secrets and workflow availability follows permissions", () => {
  assert.equal(displayValue({ passwordHash: "secret" }), "—");
  assert.equal(
    rowLabel({ id: "one", version: null, fullName: "Synthetic" }),
    "Synthetic",
  );
  assert.equal(
    rowLabel({ id: "request_internal", version: null, receiptNo: "ZAT-REC-1" }),
    "ZAT-REC-1",
  );
  assert.equal(workflowsFor("tickets", true, ["ticket.view"], false).length, 0);
  assert.equal(
    workflowsFor("tickets", true, ["ticket.refund"], false)[0].key,
    "refund",
  );
  assert.equal(
    workflowsFor("payments", false, ["account.post"], false).length,
    0,
  );
  assert.equal(workflowsFor("payments", false, [], true).length, 1);
  for (const actions of Object.values(STAFF_WORKFLOWS))
    for (const a of actions)
      assert.match(a.path, /^\/api\/v1\/[a-z/-]+(?::id)?[a-z/-]*$/);
});

test("business presentation preserves exact decimals, company dates and restricted labels", () => {
  const field = {
    name: "amount",
    label: "Amount",
    type: "Decimal",
    required: false,
    nullable: true,
  };
  assert.equal(
    formatRecordValue(field, {
      id: "x",
      version: null,
      amount: "9999999999999999.99",
    }),
    "9,999,999,999,999,999.99",
  );
  assert.equal(
    formatRecordValue(field, { id: "x", version: null, amount: "-0.25" }),
    "-0.25",
  );
  assert.equal(
    formatRecordValue(
      { ...field, name: "customerId", reference: "customers" },
      {
        id: "x",
        version: null,
        customerId: "private-foreign-id",
        presentation: {
          timeZone: "Asia/Karachi",
          references: {
            customerId: {
              label: "Restricted or unavailable record",
              link: false,
            },
          },
        },
      },
    ),
    "Restricted or unavailable record",
  );
  assert.match(
    formatRecordValue(
      { ...field, name: "at", type: "DateTime" },
      { id: "x", version: null, at: "2026-10-29T20:00:00Z" },
    ),
    /30\WOct\W2026/,
  );
});

test("financial entry preserves large cents and rejects unsupported precision", () => {
  assert.equal(canonicalMoney("99999999999999.99"), "99999999999999.99");
  assert.equal(canonicalMoney("000125.2"), "125.20");
  for (const input of ["1.001", "-0.01", "1e3", "10000000000000000.00"]) assert.throws(() => canonicalMoney(input));
});


test("shared accounting cents preserve large carries and signed display without floats", async () => {
  const { moneyCents, formatMoneyCents } = await import("./accounting-money");
  assert.equal(formatMoneyCents(moneyCents("900719925474099.99") + moneyCents("0.01")), "900719925474100.00");
  assert.equal(formatMoneyCents(moneyCents("0.10") + moneyCents("0.20")), "0.30");
  assert.equal(formatMoneyCents(-moneyCents("100.25")), "-100.25");
  assert.throws(() => moneyCents("1.001"));
});
