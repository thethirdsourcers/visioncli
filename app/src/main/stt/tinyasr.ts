import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SpeechEngine } from "../contracts";
import { log } from "../log";
import { VoiceModels, exeNames } from "./models";
import { PartialGate } from "./partial";

// TinyASR (SpeechHelper.Kind.tinyasr on macOS): the helper from overlay/helpers/tinyasr and its ~40 MB of models ship
// with the app, in resources/tinyasr. One JSON request per line on stdin, one reply per line on stdout.

export function tinyasrDir(resourcesPath = (process as { resourcesPath?: string }).resourcesPath): string | null {
  // Packaged, else a checkout (build/main.js → ../resources), where scripts/build-tinyasr.sh puts it.
  return [resourcesPath && join(resourcesPath, "tinyasr"), join(__dirname, "../resources/tinyasr")]
    .find((d): d is string => !!d && existsSync(join(d, exeNames("tinyasr-server")[0])) && existsSync(join(d, "en-es-it-pt.tzf"))) ?? null;
}

export class TinyASREngine implements SpeechEngine {
  readonly name = "tinyasr";
  private proc: ChildProcess | null = null;
  private isReady = false;
  private starting: Promise<boolean> | null = null;
  private waiting = new Map<number, (text: string | null) => void>();
  private nextId = 0;
  private captions = new PartialGate();

  /** `helper`: the command to run instead of the bundled one (tests). */
  constructor(private helper?: [string, string[]]) {}

  static available(): boolean { return !!tinyasrDir(); }

  start(attempt = 0): Promise<boolean> {
    if (this.proc) return this.starting ?? Promise.resolve(this.isReady);
    const dir = tinyasrDir();
    const cmd = this.helper ?? (dir && ([join(dir, exeNames("tinyasr-server")[0]), [dir]] as [string, string[]]));
    if (!cmd) { log("tinyasr unavailable (its helper isn't in this build)"); return Promise.resolve(false); }
    this.isReady = false;
    const p = VoiceModels.spawnHelper(cmd[0], cmd[1], { stdio: ["pipe", "pipe", "ignore"] });
    this.proc = p;
    this.starting = new Promise<boolean>((resolve) => {
      const gone = (why: string) => {
        resolve(false);
        if (this.proc !== p) return;
        this.proc = null;
        this.isReady = false;
        this.fail();
        log(`tinyasr ${why}`);
        if (attempt < 2) void this.start(attempt + 1);
      };
      p.on("error", (e) => gone(`failed to start: ${e.message}`));
      p.on("exit", (code) => gone(`exited (${code})`));
      p.stdin!.on("error", () => {}); // it exited while we wrote: "exit" deals with it
      let buffer = "";
      p.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
        const lines = (buffer + chunk).split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
          let r: { ready?: boolean; id?: number; text?: string; ms?: number; error?: string };
          try { r = JSON.parse(line); } catch { continue; }
          if (r.ready) { if (this.proc === p) { this.isReady = true; log("tinyasr ready"); resolve(true); } continue; }
          if (r.error) log(`tinyasr: ${r.error}`);
          const done = r.id != null ? this.waiting.get(r.id) : undefined;
          if (!done) continue;
          this.waiting.delete(r.id!);
          done(r.text ?? null);
        }
      });
    });
    log("tinyasr starting");
    return this.starting;
  }

  async ready(): Promise<boolean> { return this.isReady; }
  get isRunning() { return !!this.proc; }

  stop() {
    const p = this.proc;
    this.proc = null;
    this.isReady = false;
    this.fail();
    VoiceModels.hardStop(p);
  }

  private fail() {
    for (const done of this.waiting.values()) done(null);
    this.waiting.clear();
  }

  async transcribe(wav: string, vocabulary: string[], partial = false): Promise<string> {
    if (!partial) return (await this.run(wav, vocabulary, false)) ?? "";
    const now = this.captions.begin(wav);
    return now !== null ? now : this.captions.end(await this.run(wav, vocabulary, true));
  }

  private async run(wav: string, vocab: string[], partial: boolean): Promise<string | null> {
    if (!this.isReady) {
      const starting = this.start();
      if (partial) return null;
      if (!(await Promise.race([starting, new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]))) return null;
    }
    const started = Date.now(), id = ++this.nextId;
    const text = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(id); log("tinyasr: timed out"); resolve(null); }, partial ? 4000 : 15_000);
      this.waiting.set(id, (t) => { clearTimeout(timer); resolve(t); });
      this.proc!.stdin!.write(JSON.stringify({ id, wav, vocab }) + "\n");
    });
    if (!partial) log(`tinyasr: ${Date.now() - started}ms`);
    return text;
  }
}
