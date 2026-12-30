import assert from "node:assert/strict";
import { test } from "node:test";
import { type Op, send } from "../src/apple-events.js";

// Needs no browser: the helper script parses, answers in order and reports errors without dying.
test("the Apple event helper answers and survives an error", { skip: process.platform !== "darwin" }, async () => {
  assert.equal(await send(undefined, "running", []), null);
  await assert.rejects(send(undefined, "nope" as Op), /not a function/);
  assert.equal(await send(undefined, "running", []), null);
});
