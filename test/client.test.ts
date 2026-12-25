import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { connectHub, hubTransport } from "../src/client.ts";
import { createChat } from "../src/core.ts";

/** A page socket the test plays the hub on. */
class FakeWS {
  static OPEN = 1;
  static all: FakeWS[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(public url: string) {
    FakeWS.all.push(this);
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  hub(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const g = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, PropertyDescriptor | undefined> = {};
const KEYS = [
  "WebSocket",
  "document",
  "location",
  "history",
  "sessionStorage",
  "addEventListener",
  "removeEventListener",
];
let doc: { visibilityState: string; fire(): void };
let win: Map<string, Set<() => void>>;

beforeEach(() => {
  for (const k of KEYS) saved[k] = Object.getOwnPropertyDescriptor(g, k);
  FakeWS.all = [];
  const docL = new Set<() => void>();
  doc = {
    visibilityState: "visible",
    fire: () => docL.forEach((f) => f()),
  };
  win = new Map();
  const store = new Map<string, string>();
  const def = (k: string, value: unknown) =>
    Object.defineProperty(g, k, { value, configurable: true, writable: true });
  def("WebSocket", FakeWS);
  def("document", {
    get visibilityState() {
      return doc.visibilityState;
    },
    addEventListener: (_: string, f: () => void) => docL.add(f),
    removeEventListener: (_: string, f: () => void) => docL.delete(f),
  });
  def("location", { href: "https://app.example.com/settings", pathname: "/settings" });
  def("history", { pushState() {}, replaceState() {} });
  def("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  def("addEventListener", (t: string, f: () => void) => {
    if (!win.has(t)) win.set(t, new Set());
    win.get(t)!.add(f);
  });
  def("removeEventListener", (t: string, f: () => void) => win.get(t)?.delete(f));
});

afterEach(() => {
  for (const k of KEYS) {
    const d = saved[k];
    if (d) Object.defineProperty(g, k, d);
    else delete g[k];
  }
});

const opts = { url: "/api/chat", label: "/settings test" };

describe("hubTransport", () => {
  it("connects with the label and the tab's page id, and goes live on open", () => {
    const chat = createChat({ transport: hubTransport(opts) });
    chat.start();
    expect(chat.getState().status).toBe("connecting");
    const ws = FakeWS.all[0]!;
    expect(ws.url).toBe("wss://app.example.com/api/chat?label=%2Fsettings+test");
    ws.open();
    expect(chat.getState().status).toBe("live");
    ws.hub({
      type: "state",
      pending: null,
      sessions: [],
      listeners: 1,
      pages: [],
      self: "page-123",
    });
    expect(chat.getState().listeners).toBe(1);
    // A reconnect carries the page id the hub gave this tab.
    ws.drop();
    expect(FakeWS.all[1]!.url).toContain("page=page-123");
  });

  describe("reconnecting", () => {
    const last = () => FakeWS.all.at(-1)!;
    const wake = (t: string) => win.get(t)?.forEach((f) => f());
    const start = (more = {}) => {
      const chat = createChat({ transport: hubTransport({ ...opts, ...more }) });
      chat.start();
      return chat;
    };
    beforeEach(() => void jest.useFakeTimers());
    afterEach(() => void jest.useRealTimers());

    it("never redials after a 4xxx close, by a timer or by online; update() does", () => {
      const chat = start();
      last().open();
      last().drop(4403);
      jest.advanceTimersByTime(600_000);
      wake("online");
      expect(FakeWS.all.length).toBe(1);
      expect(chat.getState().status).toBe("offline");
      chat.update();
      expect(FakeWS.all.length).toBe(2);
      chat.close();
    });

    it("retries one that never opened after a delay, not at once", () => {
      const chat = start();
      last().drop();
      jest.advanceTimersByTime(499);
      expect(FakeWS.all.length).toBe(1);
      jest.advanceTimersByTime(501);
      expect(FakeWS.all.length).toBe(2);
      last().open();
      expect(chat.getState().status).toBe("live");
      jest.advanceTimersByTime(600_000);
      expect(FakeWS.all.length).toBe(2);
      chat.close();
    });

    it("gives up after 10 retries that never opened, until a wake", () => {
      const chat = start();
      for (let i = 0; i < 12; i++) {
        if (last().readyState === 0) last().drop();
        jest.advanceTimersByTime(60_000);
      }
      expect(FakeWS.all.length).toBe(11);
      wake("online");
      expect(FakeWS.all.length).toBe(12);
      last().drop(); // the backoff started over
      jest.advanceTimersByTime(1000);
      expect(FakeWS.all.length).toBe(13);
      chat.close();
    });

    it("a page shown while the last try is under way gets its retries back", () => {
      const chat = start();
      for (let i = 0; i < 10; i++) {
        last().drop();
        jest.advanceTimersByTime(60_000);
      }
      expect(FakeWS.all.length).toBe(11);
      doc.fire();
      last().drop();
      jest.advanceTimersByTime(1000);
      expect(FakeWS.all.length).toBe(12);
      chat.close();
    });

    it("one that opens in between starts the count of failed ones over", () => {
      const chat = start();
      for (let i = 0; i < 12; i++) {
        last().drop();
        jest.advanceTimersByTime(60_000);
        last().open();
        jest.advanceTimersByTime(5000);
        last().drop(); // redialled at once
      }
      expect(FakeWS.all.length).toBe(25);
      chat.close();
    });

    it("an open socket dropped while the page is hidden waits until it is shown", () => {
      const chat = start();
      last().open();
      doc.visibilityState = "hidden";
      last().drop();
      jest.advanceTimersByTime(60_000);
      expect(FakeWS.all.length).toBe(1);
      doc.visibilityState = "visible";
      doc.fire();
      expect(FakeWS.all.length).toBe(2);
      chat.close();
    });

    it("spreads the retries of pages dropped together", () => {
      const chats = Array.from({ length: 40 }, () => start());
      FakeWS.all.forEach((ws) => ws.drop());
      jest.advanceTimersByTime(750);
      expect(FakeWS.all.length).toBeGreaterThan(40);
      expect(FakeWS.all.length).toBeLessThan(80);
      for (const chat of chats) chat.close();
    });

    it("update() starts the backoff over, but not while a socket is open", () => {
      const chat = start();
      last().open();
      last().drop(); // the first drop: redialled at once
      last().open();
      chat.update();
      last().drop(); // still the second one: it waits
      expect(FakeWS.all.length).toBe(2);
      chat.update();
      expect(FakeWS.all.length).toBe(3);
      last().open();
      last().drop(); // a first drop again
      expect(FakeWS.all.length).toBe(4);
      chat.close();
    });

    it("backs off from a hub that accepts and drops, and starts over after a good socket", () => {
      const chat = start();
      for (let i = 0; i < 600; i++) {
        if (last().readyState === 0) {
          last().open();
          last().drop();
        }
        jest.advanceTimersByTime(100);
      }
      expect(FakeWS.all.length).toBeGreaterThan(5);
      expect(FakeWS.all.length).toBeLessThan(10);
      jest.advanceTimersByTime(60_000); // the next retry (update() would reset by itself)
      last().open();
      jest.advanceTimersByTime(5000);
      const n = FakeWS.all.length;
      last().drop();
      expect(FakeWS.all.length).toBe(n + 1); // at once
      chat.close();
    });

    it("online redials now instead of waiting, and leaves an open socket alone", () => {
      const chat = start();
      last().drop();
      wake("online");
      expect(FakeWS.all.length).toBe(2);
      last().open();
      wake("online");
      jest.advanceTimersByTime(60_000);
      expect(FakeWS.all.length).toBe(2);
      expect(last().readyState).toBe(1);
      chat.close();
    });

    it("does not retry while hidden or unwanted, nor after stop", async () => {
      let want = true;
      const chat = start({ wanted: () => want });
      last().drop();
      doc.visibilityState = "hidden";
      jest.advanceTimersByTime(60_000); // the timer itself re-checks
      wake("online");
      expect(FakeWS.all.length).toBe(1);
      doc.visibilityState = "visible";
      doc.fire();
      expect(FakeWS.all.length).toBe(2);
      last().drop();
      want = false;
      jest.advanceTimersByTime(60_000);
      expect(FakeWS.all.length).toBe(2);
      want = true;
      chat.update();
      last().drop();
      chat.stop();
      await Promise.resolve();
      jest.advanceTimersByTime(60_000);
      expect(FakeWS.all.length).toBe(3);
      expect(win.get("online")?.size).toBe(0);
    });
  });

  it("runs eval only with evalCode, and reports the result", async () => {
    const off = createChat({ transport: hubTransport(opts) });
    off.start();
    const a = FakeWS.all[0]!;
    a.open();
    a.hub({ type: "eval", id: "e1", to: "p", code: "1 + 1" });
    await Bun.sleep(0);
    expect(a.sent).toEqual([]);
    off.close();

    const on = createChat({ transport: hubTransport({ ...opts, evalCode: true }) });
    on.start();
    const b = FakeWS.all[1]!;
    b.open();
    b.hub({ type: "eval", id: "e1", to: "p", code: "1 + 1" });
    await Bun.sleep(0);
    expect(b.sent[0]).toMatchObject({ type: "result", id: "e1", to: "p", ok: true, value: "2" });
    expect(on.getState().evalRan).toBe(true);
    on.close();
  });

  it("stop removes its listeners and closes; start again reconnects", async () => {
    const chat = createChat({ transport: hubTransport(opts) });
    chat.start();
    FakeWS.all[0]!.open();
    chat.stop();
    await Promise.resolve();
    expect(FakeWS.all[0]!.readyState).toBe(3);
    expect(win.get("pageshow")?.size ?? 0).toBe(0);
    chat.start();
    expect(FakeWS.all.length).toBe(2);
    expect(win.get("pageshow")?.size).toBe(1);
  });

  it("a hidden page keeps the socket until IDLE_MS; pageshow re-checks wanted()", () => {
    const chat = createChat({ transport: hubTransport(opts) });
    chat.start();
    FakeWS.all[0]!.open();
    doc.visibilityState = "hidden";
    doc.fire();
    expect(chat.getState().status).toBe("live"); // not yet: IDLE_MS
    chat.close();
    expect(chat.getState().status).toBe("closed");

    const again = createChat({ transport: hubTransport({ ...opts, wanted: () => false }) });
    again.start();
    expect(FakeWS.all.length).toBe(1);
    doc.visibilityState = "visible";
    for (const f of win.get("pageshow") ?? []) f();
    expect(FakeWS.all.length).toBe(1); // wanted() still says no
  });
});

describe("connectHub", () => {
  it("keeps a target chosen while the socket is still connecting", () => {
    const target = { target: "/words", presence() {} };
    const box = target as unknown as Parameters<typeof connectHub>[0];
    const hub = connectHub(box, opts);
    const ws = FakeWS.all[0]!;
    target.target = "/reader";
    box.onTarget!(target.target);
    ws.open();
    hub.close();
    expect(ws.sent).toContainEqual({ type: "page", node: "/reader" });
  });
  it("sends the box's node, routes presence frames to the box, and moves the node on setTarget", () => {
    const got: unknown[] = [];
    const box = {
      target: "/words",
      presence: (f: unknown) => got.push(f),
    } as unknown as Parameters<typeof connectHub>[0];
    const hub = connectHub(box, opts);
    const ws = FakeWS.all[0]!;
    expect(new URL(ws.url).searchParams.get("node")).toBe("/words");
    ws.open();
    ws.hub({ type: "presence", node: "/words", members: [], at: 1 });
    expect(got).toEqual([{ type: "presence", node: "/words", members: [], at: 1 }]);
    box.onTarget!("/other");
    expect(ws.sent.at(-1)).toEqual({ type: "page", node: "/other" });
    hub.close();
    expect(got.at(-1)).toBeNull();
  });
  it("puts the box on a chat, and wires its callbacks to the chat's actions", () => {
    const box = {} as Parameters<typeof connectHub>[0];
    const hub = connectHub(box, opts);
    expect(box.chat).toBe(hub.chat);
    const ws = FakeWS.all[0]!;
    ws.open();
    expect(box.onSend!("hi", "/words")).toBe(true);
    expect(ws.sent[0]).toMatchObject({ type: "chat", text: "hi", to: "/words" });
    const attachments = [{ id: "f1", name: "a.png", type: "image/png", size: 3 }];
    box.onSend!("see", undefined, { context: { path: "/words" }, attachments });
    expect(ws.sent[1]).toMatchObject({ context: { path: "/words" }, attachments });
    box.onEnd!({ pair: "p", code: "c", label: "", at: 0 });
    expect(ws.sent[2]).toEqual({ type: "revoke", pair: "p" });
    hub.close();
    expect(hub.chat.getState().status).toBe("closed");
  });
});
