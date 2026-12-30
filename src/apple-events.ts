import { type ChildProcess, spawn } from "node:child_process";

// Chrome/Brave on macOS, by process id. AppleScript's `tell application "Google Chrome"` can't say which one it means:
// with a headless Chrome running too (test runs, other agents) macOS may hand the event to that one, and pages open
// where nobody sees them. So the Apple events are built here and sent to the visible browser's process. One osascript
// stays open for all calls, which also saves starting a process (0.2 s) for each.

const HELPER = String.raw`
ObjC.import('AppKit'); // note: the bridge hands NSInteger values over as strings
const D = $.NSAppleEventDescriptor, B = { 'Google Chrome': 'com.google.Chrome', 'Brave Browser': 'com.brave.Browser', 'Chromium': 'org.chromium.Chromium' };
const cc = s => [...s].reduce((n, c) => (n * 256 + c.charCodeAt(0)) >>> 0, 0);
const str = s => D.descriptorWithString($(s)), int = n => D.descriptorWithInt32(n), type = s => D.descriptorWithTypeCode(cc(s)), en = s => D.descriptorWithEnumCode(cc(s));
const rec = (o, as) => { const r = D.recordDescriptor; for (const k in o) r.setDescriptorForKeyword(o[k], cc(k)); return as ? r.coerceToDescriptorType(cc(as)) : r; };
const spec = (want, form, seld, from) => rec({ want: type(want), form: en(form), seld, from }, 'obj ');
const all = D.descriptorWithDescriptorTypeData(cc('abso'), $.NSData.alloc.initWithBase64EncodedStringOptions($('IGxsYQ=='), 0)); // 'all '
const prop = (p, from) => spec('prop', 'prop', type(p), from), win = w => spec('cwin', 'indx', int(w), D.nullDescriptor);
const tab = (w, i) => spec('CrTb', 'indx', int(i), win(w)), active = () => prop('acTa', win(1));
function val(d) {
  if (d.isNil()) return null;
  if (d.descriptorType === cc('list')) { const out = []; for (let i = 1; i <= d.numberOfItems; i++) out.push(val(d.descriptorAtIndex(i))); return out; }
  if (d.descriptorType === cc('long')) return d.int32Value;
  return d.descriptorType === cc('type') ? null : ObjC.unwrap(d.stringValue) ?? null;
}
function send(pid, ev, direct, params, secs) {
  const e = D.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(cc(ev.slice(0, 4)), cc(ev.slice(4)), D.descriptorWithProcessIdentifier(pid), -1, 0);
  if (direct) e.setParamDescriptorForKeyword(direct, cc('----'));
  for (const k in params) e.setParamDescriptorForKeyword(params[k], cc(k));
  const err = $(), r = e.sendEventWithOptionsTimeoutError(3, secs || 8, err); // not Ref(): reading its error crashes osascript
  if (r.isNil()) throw new Error('The browser did not answer (' + err.code + ')');
  const n = r.paramDescriptorForKeyword(cc('errn')), s = r.paramDescriptorForKeyword(cc('errs'));
  if (!s.isNil() || (!n.isNil() && n.int32Value)) throw new Error((s.isNil() ? 'Browser error' : ObjC.unwrap(s.stringValue)) + (n.isNil() ? '' : ' (' + n.int32Value + ')'));
  return val(r.paramDescriptorForKeyword(cc('----')));
}
const get = (pid, s) => send(pid, 'coregetd', s), set = (pid, s, v) => send(pid, 'coresetd', s, { data: v });
// The browser with windows on screen (a headless one is background-only): the front one, else the first started.
function visible(name) {
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.date); // lets AppKit notice apps that started, quit or came forward
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(B[name]), out = [];
  for (let i = 0; i < apps.count; i++) { const a = apps.objectAtIndex(i); if (Number(a.activationPolicy) === 0 && !a.terminated) out.push(a); }
  const at = a => a.launchDate.isNil() ? 0 : a.launchDate.timeIntervalSince1970;
  return out.sort((a, b) => b.active - a.active || at(a) - at(b))[0];
}
const ops = {
  running: (_, names) => names.find(n => visible(n)) ?? null,
  tabs: p => { const w = spec('cwin', 'indx', all, D.nullDescriptor), t = spec('CrTb', 'indx', all, w); return [get(p, prop('acTI', w)), get(p, prop('pnam', t)), get(p, prop('URL ', t))]; },
  js: (p, code) => send(p, 'CrSuExJa', active(), { JvSc: str(code) }, 10),
  show: (p, w, i) => { set(p, prop('acTI', win(w)), int(i)); set(p, prop('pidx', win(w)), int(1)); },
  ids: p => get(p, prop('ID  ', spec('CrTb', 'indx', all, spec('cwin', 'indx', all, D.nullDescriptor)))),
  load: (p, w, i, url) => { set(p, prop('URL ', w ? tab(w, i) : active()), str(url)); },
  window: p => { if (!send(p, 'corecnte', D.nullDescriptor, { kocl: type('cwin') })) send(p, 'corecrel', null, { kocl: type('cwin') }); },
  create: (p, url) => { const t = { kocl: type('CrTb'), insh: rec({ kobj: win(1), kpos: en('end ') }, 'insl') }; if (url) t.prdt = rec({ 'URL ': str(url) });
    send(p, 'corecrel', null, t); return get(p, prop('ID  ', active())); },
  act: (p, ev) => { send(p, ev, active()); },
  activate: p => { const min = prop('pmnd', win(1)); if (get(p, min) === 'true') set(p, min, D.descriptorWithBoolean(false)); send(p, 'miscactv'); },
};
const out = $.NSFileHandle.fileHandleWithStandardOutput, input = $.NSFileHandle.fileHandleWithStandardInput;
function answer(line) {
  const q = JSON.parse(line), r = { id: q.id };
  try {
    const a = q.browser ? visible(q.browser) : null;
    if (q.browser && !a) throw new Error(q.browser + " isn't open.");
    r.value = ops[q.op](a ? a.processIdentifier : 0, ...q.args) ?? null;
  } catch (e) { r.error = String(e.message || e); }
  out.writeData($(JSON.stringify(r) + '\n').dataUsingEncoding(4));
}
function run() {
  let buf = $.NSMutableData.data;
  for (;;) {
    const d = input.availableData;
    if (!Number(d.length)) return;
    buf.appendData(d);
    const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(buf, 4)); // undefined while a character is cut in half
    if (!text || !text.endsWith('\n')) continue;
    buf = $.NSMutableData.data;
    for (const l of text.split('\n')) if (l) answer(l);
  }
}`;

export type Op = "running" | "tabs" | "js" | "show" | "ids" | "load" | "window" | "create" | "act" | "activate";
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

const IDLE_MS = 5 * 60_000;
let helper: ChildProcess | undefined;
let idle: NodeJS.Timeout | undefined;
let next = 1;
const pending = new Map<number, Pending>();

function start(): ChildProcess {
  const p = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", HELPER], { stdio: ["pipe", "pipe", "ignore"] });
  const gone = () => {
    if (helper !== p) return;
    helper = undefined;
    for (const w of pending.values()) w.reject(new Error("The browser helper stopped. Try again."));
    pending.clear();
  };
  p.on("exit", gone).on("error", gone);
  p.stdin!.on("error", gone);
  let buf = "";
  p.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (buf + chunk).split("\n");
    buf = lines.pop()!;
    for (const l of lines) {
      const r = JSON.parse(l), w = pending.get(r.id);
      pending.delete(r.id);
      if (r.error !== undefined) w?.reject(new Error(r.error)); else w?.resolve(r.value);
    }
  });
  // An open helper doesn't keep a one-off command (`visioncli quick …`) alive; a waiting call does, by its timer.
  p.unref();
  (p.stdin as any).unref?.();
  (p.stdout as any).unref?.();
  return p;
}

/** One request to the visible `browser` (undefined: none in particular). */
export function send<T>(browser: string | undefined, op: Op, ...args: unknown[]): Promise<T> {
  const p = (helper ??= start()), id = next++;
  clearTimeout(idle);
  idle = setTimeout(() => p.kill(), IDLE_MS);
  idle.unref();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { p.kill(); reject(new Error("The browser didn't answer.")); }, 12_000);
    const end = <V,>(fn: (v: V) => void) => (v: V) => { clearTimeout(timer); fn(v); };
    pending.set(id, { resolve: end(resolve), reject: end(reject) });
    p.stdin!.write(JSON.stringify({ id, browser, op, args }) + "\n");
  });
}
