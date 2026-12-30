import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { TinyASREngine, tinyasrDir } from "../../src/main/stt/tinyasr";
import { exeNames } from "../../src/main/stt/models";

const dir = mkdtempSync(join(tmpdir(), "vcli-tiny-"));
// Speaks tinyasr-server's protocol; "slow" answers after the next one, "die" exits, "bad" is an error.
const script = join(dir, "helper.cjs");
writeFileSync(script, `
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  out({ ready: true });
  require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
    const r = JSON.parse(l);
    if (r.wav === "die") process.exit(3);
    if (r.wav === "bad") return out({ id: r.id, error: "not a WAV file" });
    setTimeout(() => out({ id: r.id, text: r.wav + " é " + r.vocab.join(",") }), r.wav === "slow" ? 150 : 0);
  }).on("close", () => process.exit(0));`);
const e = new TinyASREngine([process.execPath, [script]]);
after(() => e.stop());

test("tinyasr: starts by itself, answers go to their own question, errors are no text", async () => {
  const [slow, quick] = await Promise.all([e.transcribe("slow", ["Laravel"]), e.transcribe("quick", [])]);
  assert.equal(slow, "slow é Laravel");
  assert.equal(quick, "quick é ");
  assert.equal(await e.transcribe("bad", []), "");
  assert.equal(await e.transcribe("caption", [], true), "caption é ");
});

test("tinyasr: a helper that dies gives no text (at once) and is started again", async () => {
  const started = Date.now();
  assert.equal(await e.transcribe("die", []), "");
  assert.ok(Date.now() - started < 5000);
  assert.equal(await e.transcribe("again", []), "again é ");
  e.stop();
  assert.equal(e.isRunning, false);
  assert.equal(await e.transcribe("after stop", []), "after stop é ");
});

test("tinyasr: a helper that can't start gives up", async () => {
  const none = new TinyASREngine([join(dir, "missing"), []]);
  assert.equal(await none.start(), false);
  assert.equal(await none.transcribe("x", [], true), "");
  none.stop();
});

test("tinyasr: offered only with both its helper and its model", () => {
  const res = join(dir, "res"), d = join(res, "tinyasr");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, exeNames("tinyasr-server")[0]), "");
  assert.notEqual(tinyasrDir(res), d);
  writeFileSync(join(d, "en-es-it-pt.tzf"), "");
  assert.equal(tinyasrDir(res), d);
});
