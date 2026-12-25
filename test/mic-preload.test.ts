import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MicElement } from "../src/mic-button.ts";
import { armPreload, preloadVad, sileroVad, vadFromScripts } from "../src/mic-audio.ts";

const g = globalThis as Record<string, unknown>;
const KEYS = [
  "fetch",
  "document",
  "CSS",
  "vad",
  "navigator",
  "AudioContext",
  "__liagentMic",
  "__liagentPageAudio",
  "requestIdleCallback",
  "cancelIdleCallback",
];
let saved: [string, PropertyDescriptor | undefined][] = [];
const put = (k: string, value: unknown) =>
  Object.defineProperty(g, k, { value, configurable: true, writable: true });

let got: string[] = [];
let replies: { credentials?: string; r: Response }[] = [];
let down = false;
beforeEach(() => {
  saved = KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]);
  got = [];
  replies = [];
  down = false;
  put("fetch", async (u: string, init?: RequestInit) => {
    got.push(u);
    const r = new Response("x", { status: down ? 503 : 200 });
    replies.push({ credentials: init?.credentials, r });
    return r;
  });
});
afterEach(() => {
  for (const [k, d] of saved)
    if (d) Object.defineProperty(g, k, d);
    else delete g[k];
});

const noMic = () => ({
  MicVAD: {
    new: async () => {
      throw new Error("the preload must not start a VAD");
    },
  },
});

describe("preloadVad", () => {
  it("runs the loader and fetches the model, the worklet and the wasm, once", async () => {
    const src = {
      load: async () => noMic(),
      baseAssetPath: "/a/vad/",
      onnxWASMBasePath: "/a/ort/",
    };
    expect(await preloadVad(src)).toBe(true);
    expect(got.sort()).toEqual([
      "/a/ort/ort-wasm-simd-threaded.mjs",
      "/a/ort/ort-wasm-simd-threaded.wasm",
      "/a/vad/silero_vad_v5.onnx",
      "/a/vad/vad.worklet.bundle.min.js",
    ]);
    // The tap finds them in the HTTP cache: read to the end, with the credentials mode it uses.
    expect(replies.map((x) => [x.credentials, x.r.bodyUsed])).toEqual(
      Array(4).fill(["same-origin", true]),
    );
    expect(await preloadVad(src)).toBe(true);
    expect(got).toHaveLength(4);
  });

  it("asks for what the tap will: the model, and paths given as MicVAD options", async () => {
    await preloadVad({
      load: async () => noMic(),
      model: "legacy",
      baseAssetPath: "/no/",
      options: { baseAssetPath: "/b/" },
    });
    expect(got.sort()).toEqual(["/b/silero_vad_legacy.onnx", "/b/vad.worklet.bundle.min.js"]);
    got = [];
    // A model VadConfig does not list (vad-web 0.0.31 added "v6"), handed on as an option.
    await preloadVad({
      load: async () => noMic(),
      baseAssetPath: "/v6/",
      options: { model: "v6" },
    });
    expect(got.sort()).toEqual(["/v6/silero_vad_v6.onnx", "/v6/vad.worklet.bundle.min.js"]);
  });

  it("a failure is false, never a rejection, and is tried again", async () => {
    const src = { load: async () => noMic(), baseAssetPath: "/c/" };
    down = true;
    expect(await preloadVad(src)).toBe(false);
    down = false;
    expect(await preloadVad(src)).toBe(true);
    expect(got).toHaveLength(4);
    got = [];
    const offline = async () => {
      throw new Error("offline");
    };
    expect(await preloadVad({ load: offline, baseAssetPath: "/d/" })).toBe(false);
    expect(got).toEqual([]); // no model for code that did not arrive
  });
});

describe("a tap while the preload's scripts are still loading", () => {
  /** document.head and querySelector for <script src>, loaded by hand. */
  class Script extends EventTarget {
    src = "";
    async = false;
    attrs = new Set<string>();
    setAttribute(k: string) {
      this.attrs.add(k);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    remove() {
      scripts = scripts.filter((s) => s !== this);
    }
  }
  let scripts: Script[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));
  beforeEach(() => {
    scripts = [];
    put("CSS", { escape: (s: string) => s });
    put("document", {
      createElement: () => new Script(),
      querySelector: (sel: string) => scripts.find((s) => sel === `script[src="${s.src}"]`) ?? null,
      head: { append: (s: Script) => void scripts.push(s) },
    });
  });
  const ev = { onSpeechStart() {}, onSpeechEnd() {}, onMisfire() {} };

  it("waits for them instead of failing over to the energy gate", async () => {
    const src = vadFromScripts("/e/vad", "/e/ort");
    const warm = preloadVad(src);
    await tick();
    let settled = false;
    const tap = sileroVad(ev, {} as MediaStream, src).finally(() => (settled = true));
    await tick();
    expect(settled).toBe(false);
    scripts[0]!.dispatchEvent(new Event("load"));
    await tick();
    expect(scripts.map((s) => s.src)).toEqual(["/e/ort/ort.wasm.min.js", "/e/vad/bundle.min.js"]);
    expect(settled).toBe(false);
    put("vad", { MicVAD: { new: async () => ({ start() {}, pause() {}, destroy() {} }) } });
    scripts[1]!.dispatchEvent(new Event("load"));
    expect(await tap).toBeDefined();
    expect(await warm).toBe(true);
    // They have run: nothing is left to wait for.
    expect(await preloadVad(src)).toBe(true);
    expect(scripts).toHaveLength(2);
  });

  it("hears that they failed, and the next tap loads them again", async () => {
    const src = vadFromScripts("/f/vad", "/f/ort");
    const warm = preloadVad(src);
    await tick();
    const tap = sileroVad(ev, {} as MediaStream, src).catch((e: Error) => e.message);
    await tick();
    scripts[0]!.dispatchEvent(new Event("error"));
    expect(await tap).toBe("could not load /f/ort/ort.wasm.min.js");
    expect(await warm).toBe(false);
    expect(scripts).toEqual([]);
  });

  it("a script the page put there itself counts as loaded, as before", async () => {
    for (const u of ["/h/ort/ort.wasm.min.js", "/h/vad/bundle.min.js"])
      scripts.push(Object.assign(new Script(), { src: u }));
    put("vad", noMic());
    expect(await preloadVad(vadFromScripts("/h/vad", "/h/ort"))).toBe(true);
  });
});

describe("armPreload: <liagent-mic vad-preload>", () => {
  it("unset: nothing; idle: when idle or on intent; intent: only then; undone on disconnect", () => {
    let idle: (() => void)[] = [];
    put("requestIdleCallback", (f: () => void) => idle.push(f));
    put("cancelIdleCallback", (id: number) => void delete idle[id - 1]);
    let n = 0;
    const el = new EventTarget();
    const enter = () => void el.dispatchEvent(new Event("pointerenter"));
    for (const off of [null, "off", "none"]) {
      const undo = armPreload(el, off, () => void n++);
      enter();
      undo();
    }
    expect([n, idle.length]).toEqual([0, 0]);

    let undo = armPreload(el, "intent", () => void n++);
    expect(idle.length).toBe(0);
    enter();
    el.dispatchEvent(new Event("focusin"));
    expect(n).toBe(2);
    undo();
    enter();
    expect(n).toBe(2);

    undo = armPreload(el, "idle", () => void n++);
    idle[0]!();
    enter();
    expect(n).toBe(4);
    undo();
    idle = [];
    undo = armPreload(el, "", () => void n++);
    undo();
    expect(idle.filter(Boolean)).toEqual([]);
  });

  it("idle while the browser asks to save data: only on intent", () => {
    let idle = 0;
    put("requestIdleCallback", () => ++idle);
    put("navigator", { connection: { saveData: true } });
    let n = 0;
    const el = new EventTarget();
    const undo = armPreload(el, "idle", () => void n++);
    expect(idle).toBe(0);
    el.dispatchEvent(new Event("pointerenter"));
    expect(n).toBe(1);
    undo();
  });

  it("the element arms it when connected, again when the attribute changes, not once removed", () => {
    let idle: (() => void)[] = [];
    put("requestIdleCallback", (f: () => void) => idle.push(f));
    put("cancelIdleCallback", (id: number) => void delete idle[id - 1]);
    put("navigator", { mediaDevices: { getUserMedia() {} } });
    put("AudioContext", class {});
    put("document", new EventTarget());
    put("__liagentMic", undefined);
    put("__liagentPageAudio", undefined);
    const events = new EventTarget();
    let mode = "idle";
    let n = 0;
    const el = Object.assign(new MicElement() as object, {
      shadow: {}, // built: no button here
      vad: async () => (n++, noMic()),
      getAttribute: (k: string) => (k === "vad-preload" ? mode : null),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    }) as unknown as MicElement;
    const pending = () => idle.filter(Boolean).length;
    const enter = () => void events.dispatchEvent(new Event("pointerenter"));
    const set = (m: string) => {
      mode = m;
      el.attributeChangedCallback("vad-preload");
    };

    set("idle"); // before it is on the page
    expect(pending()).toBe(0);
    el.connectedCallback();
    expect(pending()).toBe(1);
    idle.find(Boolean)!();
    enter();
    expect(n).toBe(2);
    set("intent");
    expect(pending()).toBe(0);
    enter();
    expect(n).toBe(3);
    set("off");
    enter();
    expect(n).toBe(3);

    set("idle");
    el.disconnectedCallback();
    enter();
    set("idle");
    expect([pending(), n]).toEqual([0, 3]);
    el.connectedCallback();
    expect(pending()).toBe(1);
    el.disconnectedCallback();
  });

  it("the element watches the attribute, and without a VAD source preloads nothing", async () => {
    expect(MicElement.observedAttributes).toContain("vad-preload");
    const el = { vadSource: () => undefined } as unknown as MicElement;
    expect(await MicElement.prototype.preloadVad.call(el)).toBe(false);
    expect(got).toEqual([]);
  });
});
