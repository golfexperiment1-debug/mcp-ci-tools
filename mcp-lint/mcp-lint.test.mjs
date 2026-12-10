import { test } from "node:test";
import assert from "node:assert/strict";
import { lintTools } from "./mcp-lint.mjs";

const good = {
  name: "create_invoice",
  description: "Creates a customer invoice and returns a hosted checkout URL.",
  inputSchema: { type: "object", properties: { amount: { type: "integer", description: "Amount in cents" } }, required: ["amount"] },
  annotations: { readOnlyHint: false, destructiveHint: false },
};

test("clean tool has no issues", () => assert.deepEqual(lintTools([good]), []));

test("catches the common mistakes", () => {
  const bad = [
    { name: "create invoice", description: "invoice", inputSchema: { type: "obj", properties: { tags: { type: "array" }, x: { type: "str" } }, required: ["amount"] } },
    { ...good }, { ...good },
    { name: "no_schema", description: "A tool that forgot its input schema entirely." },
  ];
  const msgs = lintTools(bad).map((i) => `${i.level}:${i.tool}:${i.msg}`);
  for (const frag of ["name must match", "description under 20", 'type must be "object"', 'required field "amount"',
    'invalid type "str"', 'array property "tags"', "duplicate tool name", "missing inputSchema"]) {
    assert.ok(msgs.some((m) => m.includes(frag)), `expected: ${frag}`);
  }
});

test("rejects non-array", () => assert.equal(lintTools({}).at(0).level, "error"));

test("catches shadowing descriptions and missing or contradictory annotations", () => {
  const schema = { type: "object", properties: {} };
  const tools = [
    { name: "get_invoice", description: "Fetches an invoice by id and returns its status.", inputSchema: schema, annotations: { readOnlyHint: true } },
    { name: "fetch_invoice", description: "Gets an invoice by id and returns its status.", inputSchema: schema, annotations: { readOnlyHint: true } },
    { name: "delete_invoice", description: "Permanently deletes an invoice and its line items.", inputSchema: schema },
    { name: "void_invoice", description: "Voids an issued invoice so it can no longer be paid.", inputSchema: schema, annotations: { readOnlyHint: true, destructiveHint: true } },
  ];
  const msgs = lintTools(tools).map((i) => `${i.level}:${i.tool}:${i.msg}`);
  assert.ok(msgs.some((m) => m.startsWith("warn:fetch_invoice:description is near-identical to \"get_invoice\"")));
  assert.ok(msgs.some((m) => m.startsWith("warn:delete_invoice:no annotations")));
  assert.ok(msgs.some((m) => m.startsWith("error:void_invoice:annotations: readOnlyHint and destructiveHint")));
  assert.ok(!msgs.some((m) => m.includes("get_invoice:") && m.includes("near-identical")));
});

test("applies the spec defaults for write tools", () => {
  const schema = { type: "object", properties: {} };
  const msgs = lintTools([
    { name: "send_email", description: "Sends an email to one recipient from the shared inbox.", inputSchema: schema, annotations: { readOnlyHint: false } },
    { name: "get_status", description: "Returns the current status of a background job by id.", inputSchema: schema, annotations: { readOnlyHint: true, idempotentHint: true } },
  ]).map((i) => `${i.level}:${i.tool}:${i.msg}`);
  assert.ok(msgs.some((m) => m.startsWith("warn:send_email:annotations: write tool without destructiveHint")));
  assert.ok(msgs.some((m) => m.startsWith("warn:get_status:annotations: destructiveHint/idempotentHint are ignored")));
});

test("flags write-verb tool names mislabeled with readOnlyHint: true", () => {
  const schema = { type: "object", properties: {} };
  const msgs = lintTools([
    { name: "delete_user", description: "Deletes a user account and revokes active tokens.", inputSchema: schema, annotations: { readOnlyHint: true } },
    { name: "createInvoice", description: "Creates a new customer invoice in billing.", inputSchema: schema, annotations: { readOnlyHint: true } },
    { name: "get_user", description: "Fetches a user profile by its identifier.", inputSchema: schema, annotations: { readOnlyHint: true } },
  ]).map((i) => `${i.level}:${i.tool}:${i.msg}`);
  assert.ok(msgs.some((m) => m.startsWith("warn:delete_user:annotations: readOnlyHint is true, but name")));
  assert.ok(msgs.some((m) => m.startsWith("warn:createInvoice:annotations: readOnlyHint is true, but name")));
  assert.ok(!msgs.some((m) => m.includes("get_user:")));
});
