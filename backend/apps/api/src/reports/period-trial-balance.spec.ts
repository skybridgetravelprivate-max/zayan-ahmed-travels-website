import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { accountSubtree } from "./period-trial-balance";

test("account heads select actual descendants rather than similar account prefixes", () => {
  const selected = accountSubtree([{ id: "head", parentId: null }, { id: "child", parentId: "head" }, { id: "grandchild", parentId: "child" }, { id: "unrelated", parentId: null }], "head");
  assert.deepEqual([...selected], ["head", "child", "grandchild"]);
});
test("missing and cyclic account heads fail before financial aggregation", () => {
  assert.throws(() => accountSubtree([], "missing"), { status: 404 });
  assert.throws(() => accountSubtree([{ id: "a", parentId: "b" }, { id: "b", parentId: "a" }], "a"), { status: 400 });
});
