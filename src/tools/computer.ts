import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { captureWindow, findWindow } from "../capture.js";
import * as computer from "../control.js";
import { describe, errorResult, imageResult } from "./common.js";

// ---- Computer control (performed by VisionCLI.app; the user approves actions unless they chose "Allow all") ----

const coords = {
  image: z.number().int().min(1).optional().describe("x/y are pixels in this attached voice-question image (1-based)"),
  screen: z.boolean().default(false).describe("x/y are screen points (e.g. from ui_elements) rather than screenshot pixels"),
};
const lookAfter = z.boolean().default(false).describe("Return a fresh screenshot of the front window after the action, to check the result");

function act<A extends { look_after?: boolean }>(fn: (args: A) => Promise<string>) {
  return async (args: A) => {
    try {
      const text = await fn(args);
      if (args.look_after) {
        const seq = computer.beginLook();
        await new Promise((r) => setTimeout(r, 200)); // the app already waits ~0.35 s for the UI before replying
        const w = await findWindow({});
        const img = await captureWindow(w);
        if (img.width) computer.rememberLook({ ...w.bounds, imageWidth: img.width, imageHeight: img.height ?? img.width }, seq);
        return imageResult(img, `${text}\nNow showing ${describe(w)}.`);
      }
      return { content: [{ type: "text" as const, text }] };
    } catch (err) {
      return errorResult(err);
    }
  };
}

// One tool call → the request the app gets (used by the tools below and by each step of do_steps).
type Coords = { image?: number; screen?: boolean };
const need = <T>(v: T | undefined, name: string): T => { if (v === undefined) throw new Error(`Missing ${name}.`); return v; };
const requests = {
  click({ element, x, y, button, count, ...c }: { element?: number; x?: number; y?: number; button?: "left" | "right"; count?: number } & Coords) {
    if (element === undefined && (x === undefined || y === undefined)) throw new Error("Give an element id or x and y.");
    return { action: "click" as const, element, ...(element === undefined ? computer.toScreen(x!, y!, c) : {}), button, count };
  },
  type_text: ({ text, element, replace, app }: { text?: string; element?: number; replace?: boolean; app?: string }) =>
    ({ action: "type" as const, text: need(text, "text"), element, replace, app }),
  press_keys: ({ keys, app }: { keys?: string; app?: string }) => ({ action: "key" as const, keys: need(keys, "keys"), app }),
  scroll: ({ x, y, dx, dy, ...c }: { x?: number; y?: number; dx?: number; dy?: number } & Coords) =>
    ({ action: "scroll" as const, ...(x !== undefined && y !== undefined ? computer.toScreen(x, y, c) : {}), dx, dy }),
  drag({ x1, y1, x2, y2, ...c }: { x1?: number; y1?: number; x2?: number; y2?: number } & Coords) {
    const a = computer.toScreen(need(x1, "x1"), need(y1, "y1"), c), b = computer.toScreen(need(x2, "x2"), need(y2, "y2"), c);
    return { action: "drag" as const, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  },
  open_app: ({ name }: { name?: string }) => ({ action: "focus_app" as const, name: need(name, "name") }),
  open_url: ({ url }: { url?: string }) => ({ action: "open_url" as const, url: need(url, "url") }),
};
const STEP_TOOLS = Object.keys(requests) as [keyof typeof requests, ...(keyof typeof requests)[]];

/** What do_steps answers: what was done, and exactly where it stopped, so nothing is done twice. */
export function stepsText(r: computer.StepsDone): string {
  const out = [r.done.length ? `Done:\n${r.done.join("\n")}` : "Nothing was done."];
  if (r.failed) out.push(`STOPPED at ${r.failed}`);
  if (r.notRun.length) out.push(`Not run:\n${r.notRun.join("\n")}`);
  return `${out.join("\n")}\nFront app: ${r.frontApp}.`;
}

const done = (r: computer.ActionDone) => `Done: ${r.done}. Front app: ${r.frontApp}.`;

/** Using the computer through VisionCLI.app: ui_elements, click, type_text, press_keys, scroll, drag, open_app, open_url, do_steps, announce. */
export function register(server: McpServer) {
  server.registerTool(
    "ui_elements",
    {
      title: "List UI elements",
      description:
        "List the buttons, fields, menus, links, tabs and text of the front app's focused window (or a named app) via Accessibility, " +
        "each with an id and its center in screen points. Use the id with click/type_text: it's far more reliable than pixel guessing.",
      inputSchema: { app: z.string().optional().describe("App name; default is the front app") },
      annotations: { readOnlyHint: true },
    },
    async ({ app }) => {
      try {
        const r = await computer.send({ action: "elements", app });
        if (!r.elements.length) return { content: [{ type: "text" as const, text: `No accessible elements found in ${r.app || "the front app"}. Use look and click by coordinates instead.` }] };
        const lines = r.elements.map((e) => `[${e.id}] ${e.role}${e.label ? ` "${e.label}"` : ""} @${e.x},${e.y}`);
        return { content: [{ type: "text" as const, text: `${r.app}:\n${lines.join("\n")}` }] };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "click",
    {
      title: "Click",
      description:
        "Click on the screen: by `element` id from ui_elements (preferred), or at x/y pixels in the last screenshot (from look, or `image` N of the voice question). " +
        "Supports right-click and double-click.",
      inputSchema: {
        element: z.number().int().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        ...coords,
        button: z.enum(["left", "right"]).default("left"),
        count: z.number().int().min(1).max(3).default(1).describe("2 = double-click"),
        look_after: lookAfter,
      },
    },
    act(async (a) => done(await computer.send(requests.click(a)))),
  );

  server.registerTool(
    "type_text",
    {
      title: "Type text",
      description:
        "Type text with the keyboard into the focused field, or into `element` (clicked first). `replace: true` sets the field's whole value instead of typing. " +
        "Use press_keys for Enter, Tab, shortcuts.",
      inputSchema: {
        text: z.string(),
        element: z.number().int().optional(),
        replace: z.boolean().default(false),
        app: z.string().optional().describe("App to type into (brought to the front first); default: the app you last worked in"),
        look_after: lookAfter,
      },
    },
    act(async (a) => done(await computer.send(requests.type_text(a)))),
  );

  server.registerTool(
    "press_keys",
    {
      title: "Press keys",
      description: 'Press a key or shortcut (not for browser navigation: use browser_open/browser_navigate), e.g. "enter", "cmd+s", "cmd+shift+p", "tab", "esc", "down". Several separated by spaces run in order: "cmd+a delete".',
      inputSchema: {
        keys: z.string(),
        app: z.string().optional().describe("App to send the keys to (brought to the front first); default: the app you last worked in"),
        look_after: lookAfter,
      },
    },
    act(async (a) => done(await computer.send(requests.press_keys(a)))),
  );

  server.registerTool(
    "scroll",
    {
      title: "Scroll",
      description: "Scroll at x/y (default: where the mouse is). dy negative = down, positive = up (lines); dx for sideways.",
      inputSchema: {
        x: z.number().optional(),
        y: z.number().optional(),
        ...coords,
        dy: z.number().int().default(-5),
        dx: z.number().int().default(0),
        look_after: lookAfter,
      },
    },
    act(async (a) => done(await computer.send(requests.scroll(a)))),
  );

  server.registerTool(
    "drag",
    {
      title: "Drag",
      description: "Drag with the left mouse button from (x1,y1) to (x2,y2): move files, select text, resize, reorder.",
      inputSchema: { x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number(), ...coords, look_after: lookAfter },
    },
    act(async (a) => done(await computer.send(requests.drag(a)))),
  );

  server.registerTool(
    "open_app",
    {
      title: "Open or switch to an app",
      description: 'Open an app, or bring it to the front if it\'s running, e.g. "Xcode", "Slack", "Simulator", "Android Studio", "Figma".',
      inputSchema: { name: z.string(), look_after: lookAfter },
    },
    act(async (a) => done(await computer.send(requests.open_app(a)))),
  );

  server.registerTool(
    "open_url",
    {
      title: "Open a URL",
      description: "Open a link or file URL with its default app (browser, Figma, Slack deep links, vscode://, etc.).",
      inputSchema: { url: z.string(), look_after: lookAfter },
    },
    act(async (a) => done(await computer.send(requests.open_url(a)))),
  );

  // One flat step shape with an enum, not a union per tool: some assistants reject tools whose schema has unions.
  server.registerTool(
    "do_steps",
    {
      title: "Do several steps at once",
      description:
        "Do 1-10 actions in a row in one call: much faster than one call per action. Use it whenever you already know the next steps from what you see " +
        "(fill several fields and click Save; open an app and press keys). The user approves the whole list once. It stops at the first step that fails, or " +
        "that touches a password or system settings, and tells you what was done. Don't use it past a point where you need to look first: element ids " +
        "only work while those elements are still there. Each step names one of the other tools and takes that tool's fields.",
      inputSchema: {
        steps: z.array(z.object({
          tool: z.enum(STEP_TOOLS),
          element: z.number().int().optional().describe("click, type_text: id from ui_elements"),
          x: z.number().optional().describe("click, scroll"),
          y: z.number().optional(),
          ...coords,
          button: z.enum(["left", "right"]).optional(),
          count: z.number().int().min(1).max(3).optional().describe("click: 2 = double-click"),
          text: z.string().optional().describe("type_text (short; long text goes in its own type_text call)"),
          replace: z.boolean().optional().describe("type_text: set the field's whole value"),
          keys: z.string().optional().describe('press_keys, e.g. "tab" or "cmd+s"'),
          app: z.string().optional().describe("type_text, press_keys: the app to send them to"),
          dx: z.number().int().optional(),
          dy: z.number().int().optional().describe("scroll: negative = down"),
          x1: z.number().optional().describe("drag from x1,y1 to x2,y2"), y1: z.number().optional(), x2: z.number().optional(), y2: z.number().optional(),
          name: z.string().optional().describe("open_app"),
          url: z.string().optional().describe("open_url"),
        })).min(1).max(10),
        look_after: lookAfter,
      },
    },
    act(async ({ steps }) => {
      const list = steps.map(({ tool, ...a }, i) => {
        try { return requests[tool](a); } catch (err) { throw new Error(`Step ${i + 1} (${tool}): ${(err as Error).message} Nothing was done.`); }
      });
      // An app from before this tool would ask the user to approve "steps" and then not know it.
      if (!(await computer.send({ action: "status" })).steps) throw new Error("This VisionCLI version can't do several steps at once. Use the single tools, and suggest updating VisionCLI.");
      return stepsText(await computer.send({ action: "steps", steps: list }));
    }),
  );

  server.registerTool(
    "announce",
    {
      title: "Tell the user out loud",
      description:
        "Show a short update in VisionCLI's bubble and say it out loud, e.g. when background work you promised to report on " +
        "has finished (\"The v0.7.6 release is live.\"). One or two short spoken sentences, plain text, no markdown.",
      inputSchema: { text: z.string().describe("What to tell the user, as it should be spoken") },
    },
    async ({ text }) => {
      try {
        await computer.send({ action: "announce", text });
        return { content: [{ type: "text" as const, text: "Announced." }] };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
