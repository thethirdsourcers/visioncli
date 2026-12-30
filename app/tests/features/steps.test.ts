import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stepLines } from "../../src/main/control/actions";
import { createControlServer, type ApprovalCard } from "../../src/main/control/server";
import type { PermissionAnswer } from "../../src/main/contracts";
import { fakes, win } from "./fakes";

// do_steps: a list of actions approved once, each still checked when it runs.

function setup(opts: { mode?: "ask" | "auto" | "off"; answer?: PermissionAnswer } = {}) {
  const f = fakes();
  const cards: ApprovalCard[] = [];
  const s = createControlServer({
    desktop: f.desktop, input: f.input, ax: f.ax, apps: f.apps, infoFile: join(mkdtempSync(join(tmpdir(), "vcli-steps-")), "c.json"),
    mode: () => opts.mode ?? "ask", assistantName: () => "Claude",
    approve: async (card) => { cards.push(card); return opts.answer ?? "allow"; },
  });
  return { f, s, cards, run: (...steps: Record<string, unknown>[]) => s.handle({ action: "steps", steps }) };
}
const did = (calls: string[]) => calls.filter((c) => !c.startsWith("focus "));

test("steps: one card lists them all, then they run in order", async () => {
  const { f, s, cards, run } = setup();
  await s.handle({ action: "elements" });
  const r = await run({ action: "type", element: 2, text: "Bob\nSmith" }, { action: "key", keys: "tab" }, { action: "click", element: 1 });
  assert.deepEqual(r, { ok: true, done: ['1. Type "Bob⏎Smith" into "Name" text', "2. Press tab", '3. Click "Save" push button'], notRun: [], frontApp: "gedit" });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].title, "Claude wants to do 3 steps");
  assert.deepEqual(cards[0].detail.map((d) => d.text), [...(r.done as string[]), "Esc stops the assistant from using your computer."]);
  assert.deepEqual(did(f.calls), ["click 200,70 left 1", "type Bob\nSmith", "key tab", "press 1"], "clicks land on the middle of the field");
});

test("steps: declined, off, and allow-all", async () => {
  const no = setup({ answer: "deny" });
  assert.match(String((await no.run({ action: "key", keys: "tab" })).error), /^The user declined these steps:\n1\. Press tab\n/);
  assert.deepEqual(no.f.calls, []);
  assert.match(String((await setup({ mode: "off" }).run({ action: "key", keys: "tab" })).error), /turned off/);
  const auto = setup({ mode: "auto" });
  assert.equal((await auto.run({ action: "key", keys: "tab" })).ok, true);
  assert.equal(auto.cards.length, 0);
});

test("steps: a list that can't be shown or run is refused before the user is asked", async () => {
  const { f, s, cards, run } = setup();
  await s.handle({ action: "elements" });
  const key = { action: "key", keys: "tab" };
  for (const [steps, why] of [
    [[], /1 to 10/], [Array(11).fill(key), /1 to 10/], [[key, { action: "steps", steps: [key] }], /Step 2: "steps" can't/],
    [[{ action: "capture" }], /can't be part/], [[{ action: "nope" }], /can't be part/], [[null], /can't be part/],
    [[key, { action: "click", element: 99 }], /Step 2: there's no element 99/], [[{ action: "type", text: "x".repeat(120) }], /too long to show/],
    [[key, { action: "type", element: 3, text: "hunter2" }], /password field needs its own approval/],
  ] as [Record<string, unknown>[], RegExp][]) assert.match(String((await run(...steps)).error), why);
  assert.equal(String((await s.handle({ action: "steps" })).error), "Give 1 to 10 steps.");
  assert.equal(cards.length, 0);
  assert.deepEqual(f.calls, []);
  assert.ok("lines" in stepLines(Array(10).fill(key), () => null));
});

test("steps: a password field or a sensitive app reached on the way stops the list", async () => {
  const a = setup({ mode: "auto" });
  a.f.input.key = async (c) => { a.f.calls.push(`key ${c}`); a.f.state.secureFocused = true; };
  const r = await a.run({ action: "key", keys: "tab" }, { action: "type", text: "hunter2" }, { action: "key", keys: "enter" });
  assert.deepEqual(r.done, ["1. Press tab"]);
  assert.match(String(r.failed), /^2\. Type "hunter2": .*is sensitive .*Do it on its own\.$/);
  assert.deepEqual(r.notRun, ["3. Press enter"]);
  assert.deepEqual(did(a.f.calls), ["key tab"]);

  const b = setup();
  b.f.apps.focus = async (n) => { b.f.state.active = win("900", n, "bitwarden"); b.f.state.windows.push(b.f.state.active); return n; };
  const q = await b.run({ action: "focus_app", name: "Bitwarden" }, { action: "click", x: 5, y: 5 });
  assert.match(String(q.failed), /^2\. Click \(5, 5\): .*sensitive/);
  assert.deepEqual(did(b.f.calls), []);
  assert.equal(b.cards.length, 1, "no second card in the middle of a list");
});

test("steps: an element that left, or a new listing, stops the list instead of clicking where it was", async () => {
  const { f, s, run } = setup({ mode: "auto" });
  await s.handle({ action: "elements" });
  f.input.key = async () => { f.state.gone.add(1); };
  const r = await run({ action: "key", keys: "enter" }, { action: "click", element: 1 });
  assert.match(String(r.failed), /^2\. Click "Save" push button: .*isn't there any more/);
  assert.deepEqual(did(f.calls), []);
  f.state.gone.clear();
  f.input.key = async () => { await s.handle({ action: "elements" }); }; // another call listed the window: ids may mean other things
  assert.match(String((await run({ action: "key", keys: "enter" }, { action: "click", element: 1 })).failed), /isn't there any more/);
});

test("steps: it follows an element that moved", async () => {
  const { f, s, run } = setup({ mode: "auto" });
  await s.handle({ action: "elements" });
  f.state.pressOk = false;
  f.input.key = async () => { f.state.elements = f.state.elements.map((e) => ({ ...e, y: e.y + 100 })); };
  assert.equal((await run({ action: "key", keys: "enter" }, { action: "click", element: 1 })).failed, undefined);
  assert.deepEqual(did(f.calls), ["press 1", "click 70,170 left 1"]);
});

test("steps: stops at the first failure", async () => {
  const { f, run } = setup();
  const r = await run({ action: "key", keys: "a" }, { action: "key", keys: "bogus" }, { action: "key", keys: "b" });
  assert.deepEqual([r.done, r.failed, r.notRun], [["1. Press a"], '2. Press bogus: Unknown key "bogus"', ["3. Press b"]]);
  assert.deepEqual(did(f.calls), ["key a"]);
});

test("steps: Esc in the middle stops the rest, even if a new question comes right after", async () => {
  const { f, s, run } = setup();
  f.input.key = async (c) => { f.calls.push(`key ${c}`); if (c === "b") { s.stopComputerControl(); s.newQuestion(); } };
  const r = await run({ action: "key", keys: "a" }, { action: "key", keys: "b" }, { action: "key", keys: "c" });
  assert.match(String(r.failed), /^3\. Press c: The user pressed Esc/);
  assert.deepEqual(did(f.calls), ["key a", "key b"]);
  s.stopComputerControl();
  assert.match(String((await run({ action: "key", keys: "a" })).error), /pressed Esc/);
});

test("a request can't approve itself", async () => {
  const { cards, s } = setup({ answer: "deny" });
  const r = await s.handle({ action: "click", x: 1, y: 1, batch: { stops: 0, more: true }, approved: true });
  assert.match(String(r.error), /declined/);
  assert.equal(cards.length, 1);
});
