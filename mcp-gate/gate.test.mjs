import { test } from "node:test";
import assert from "node:assert/strict";
import { hints, decide } from "./gate.mjs";

const t = (annotations) => ({ name: "x", annotations });

test("missing annotations fall back to the spec defaults (destructive, open world)", () => {
  assert.deepEqual(hints({ name: "x" }), { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
  assert.equal(decide({ name: "x" }, { trusted: true }), "confirm_every_call");
});

test("read-only tools run without asking on a trusted server", () => {
  assert.equal(decide(t({ readOnlyHint: true }), { trusted: true }), "auto");
});

test("hints from an untrusted server are never enough to skip confirmation", () => {
  assert.equal(decide(t({ readOnlyHint: true }), { trusted: false }), "confirm_every_call");
});

test("non-destructive writes ask once; idempotent ones can repeat after approval", () => {
  const upsert = t({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
  const append = t({ readOnlyHint: false, destructiveHint: false });
  assert.equal(decide(upsert, { trusted: true }), "confirm");
  assert.equal(decide(upsert, { trusted: true, alreadyApproved: true }), "auto");
  assert.equal(decide(append, { trusted: true, alreadyApproved: true }), "confirm");
});

test("non-boolean hints are ignored, not coerced", () => {
  assert.equal(decide(t({ readOnlyHint: "true" }), { trusted: true }), "confirm_every_call");
});
