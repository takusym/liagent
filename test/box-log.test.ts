import { UI_EN, uiStrings } from "../src/ui-strings.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it, setSystemTime } from "bun:test";
import { barWheel, ChatBox, olderLines } from "../src/box.ts";
import { CHAT_HISTORY, type ChatMessage, type Sender } from "../src/protocol.ts";
import { FakeEl, installFakeDocument } from "./fake-dom.ts";

installFakeDocument();

const line = (n: number): ChatMessage => ({
  id: `m${n}`,
  from: n % 2 ? "agent" : "owner",
  label: n % 2 ? "agent" : "me",
  text: `line ${n}`,
  at: 1_700_000_000_000 + n,
});

/** A box whose renderLog draws into a fake <ul>; attributes live in a map. */
function logBox(messages: ChatMessage[]) {
  const box = new ChatBox();
  // Messages first, while there is no shadow root, so only the log is drawn below.
  box.messages = messages;
  const attrs = new Map<string, string>();
  const self = box as unknown as Record<string, unknown>;
  self.getAttribute = (k: string) => attrs.get(k) ?? null;
  self.hasAttribute = (k: string) => attrs.has(k);
  self.setAttribute = (k: string, v: string) => {
    attrs.set(k, v);
    box.attributeChangedCallback(k);
  };
  self.removeAttribute = (k: string) => {
    attrs.delete(k);
    box.attributeChangedCallback(k);
  };
  for (const k of ["renderStatus", "onColumnScroll", "toEnd", "tryRestore", "renderFloatTexts"])
    self[k] = () => {};
  const log = new FakeEl("ul");
  self.root = {};
  self.els = { log };
  (box as unknown as { renderLog(): void }).renderLog();
  return { box, log, attrs, lines: () => log.querySelectorAll("li[data-id]") };
}

describe("collapsed-count", () => {
  it("olderLines: all but the last N, none for 0, none when N covers them", () => {
    expect(olderLines(10, 3)).toBe(7);
    expect(olderLines(10, 0)).toBe(0);
    expect(olderLines(3, 3)).toBe(0);
    expect(olderLines(2, 5)).toBe(0);
  });
  it("the property and the attribute round-trip, and the log re-renders", () => {
    const { box, attrs, lines } = logBox([1, 2, 3, 4, 5].map(line));
    expect(box.collapsedCount).toBe(0);
    box.collapsedCount = 2.7;
    expect(attrs.get("collapsed-count")).toBe("2");
    expect(box.collapsedCount).toBe(2);
    expect(lines().filter((li) => li.classList.contains("older")).length).toBe(3);
    box.collapsedCount = 0;
    expect(attrs.has("collapsed-count")).toBe(false);
    expect(lines().some((li) => li.classList.contains("older"))).toBe(false);
    attrs.set("collapsed-count", "junk");
    expect(box.collapsedCount).toBe(0);
  });
  it("renderLog marks the lines before the last N as older", () => {
    const { box, lines } = logBox([1, 2, 3, 4, 5].map(line));
    box.collapsedCount = 3;
    expect(lines().map((li) => li.classList.contains("older"))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    box.collapsedCount = 5;
    expect(lines().some((li) => li.classList.contains("older"))).toBe(false);
    box.collapsedCount = 9;
    expect(lines().some((li) => li.classList.contains("older"))).toBe(false);
  });
});

describe("the wheel over the bar", () => {
  const ev = (o: Partial<Parameters<typeof barWheel>[0]> = {}) => ({
    deltaX: 0,
    deltaY: 40,
    deltaMode: 0,
    ctrlKey: false,
    defaultPrevented: false,
    ...o,
  });
  const col = (top = 100) => ({ scrollTop: top, scrollHeight: 400, clientHeight: 100 });
  it("scrolls the history by the wheel's pixels while it can", () => {
    expect(barWheel(ev(), false, col())).toBe(40);
    expect(barWheel(ev({ deltaY: -40 }), false, col())).toBe(-40);
    expect(barWheel(ev({ deltaY: 3, deltaMode: 1 }), false, col())).toBeGreaterThan(3);
  });
  it("at the history's end the page takes it", () => {
    expect(barWheel(ev(), false, col(300))).toBe(0);
    expect(barWheel(ev({ deltaY: -40 }), false, col(0))).toBe(0);
  });
  it("one notch over the input scrolls the log once (the input's own listener has it)", () => {
    expect(barWheel(ev(), true, col())).toBe(0);
    expect(barWheel(ev({ defaultPrevented: true }), false, col())).toBe(0);
  });
  it("leaves pinch-zoom and horizontal wheels alone", () => {
    expect(barWheel(ev({ ctrlKey: true }), false, col())).toBe(0);
    expect(barWheel(ev({ deltaX: 60, deltaY: 10 }), false, col())).toBe(0);
  });
});

describe("channels in the log", () => {
  // Odd lines are 分支, every third is the world, the rest 報告.
  const chan = (m: ChatMessage) => {
    const n = Number(m.id.slice(1));
    if (n % 3 === 0) return { label: "世界", color: "oklch(0.6 0.1 90)", world: true };
    return n % 2 ? { label: "分支", color: "oklch(0.6 0.1 250)" } : { label: "報告", color: "red" };
  };
  const ids = (lis: FakeEl[]) => lis.map((li) => li.dataset.id);

  it("renderLog puts the tag before the screen-reader name", () => {
    const { box, lines } = logBox([1, 2].map(line));
    box.channelOf = chan;
    const text = lines()[0]!.querySelector("span.text")!;
    const spans = text.children.filter((c): c is FakeEl => c instanceof FakeEl);
    expect(spans.map((s) => s.className).slice(0, 2)).toEqual(["channel", "sr"]);
    expect(spans[0]!.textContent).toBe("【分支】");
    expect(spans[0]!.props["--channel"]).toBe("oklch(0.6 0.1 250)");
  });
  it("leaves out the lines the filter hides, world lines stay", () => {
    const { box, lines } = logBox([1, 2, 3, 4, 5, 6].map(line));
    box.channelOf = chan;
    box.channelFilter = "報告";
    expect(ids(lines())).toEqual(["m2", "m3", "m4", "m6"]);
    box.channelFilter = null;
    expect(ids(lines())).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
  });
  it("a filter that hides everything says so (a status for screen readers)", () => {
    const { box, log, lines } = logBox([1, 5].map(line));
    box.channelOf = chan;
    box.channelFilter = "報告";
    expect(lines()).toEqual([]);
    const hint = log.querySelector("li.filtered")!;
    expect(hint.getAttribute("role")).toBe("status");
    expect(hint.textContent).toContain("報告");
  });
  it("collapsed-count counts over the filtered lines", () => {
    const { box, lines } = logBox([1, 2, 3, 4, 5, 6, 7, 8].map(line));
    box.channelOf = chan;
    box.channelFilter = "分支";
    box.collapsedCount = 2;
    // 分支 and world: m1 m3 m5 m6 m7; only the last two show at rest.
    expect(ids(lines().filter((li) => !li.classList.contains("older")))).toEqual(["m6", "m7"]);
    expect(lines().filter((li) => li.classList.contains("older")).length).toBe(3);
  });
  it("a saved position on a filtered-out line is kept, a gone one dropped", () => {
    const { box } = logBox([1, 2, 3].map(line));
    const self = box as unknown as Record<string, unknown>;
    // The real tryRestore (logBox stubs it on the instance).
    const restore = () =>
      (ChatBox.prototype as unknown as { tryRestore(): void }).tryRestore.call(box);
    box.channelOf = chan;
    box.channelFilter = "分支";
    self.els = {
      ...(self.els as object),
      column: { clientHeight: 100, scrollTop: 0, scrollHeight: 100 },
    };
    self.restoreTo = { id: "m2", dy: 0 };
    restore();
    expect(self.restoreTo).toEqual({ id: "m2", dy: 0 });
    self.restoreTo = { id: "m9", dy: 0 };
    restore();
    expect(self.restoreTo).toBeUndefined();
  });
  it("minimized, a hidden channel's line never floats; a shown one floats with its tag", () => {
    const { box } = logBox([1, 2].map(line));
    const self = box as unknown as Record<string, unknown> & {
      addFloat(m: ChatMessage): void;
      clearFloats(): void;
      floats: Map<string, unknown>;
    };
    const floats = new FakeEl("ul");
    self.els = { ...(self.els as object), floats };
    self.placeFloat = () => {};
    box.channelOf = chan;
    box.channelFilter = "報告";
    self.addFloat(line(1));
    expect(self.floats.size).toBe(0);
    self.addFloat(line(2));
    expect(self.floats.size).toBe(1);
    expect(floats.querySelector("span.channel")!.textContent).toBe("【報告】");
    // The filter changes: the floating line of a now hidden channel goes.
    box.channelFilter = "分支";
    expect(self.floats.size).toBe(0);
    self.clearFloats();
  });
});

describe("rows are kept while they show the same", () => {
  const ids = (lis: FakeEl[]) => lis.map((li) => li.dataset.id);
  /** Which of the rows drawn before are still the same elements. */
  const kept = (before: FakeEl[], after: FakeEl[]) =>
    ids(after.filter((li) => before.includes(li)));
  const many = (n: number) => Array.from({ length: n }, (_, i) => line(i + 1));

  it("a new line keeps every other row", () => {
    const { box, lines } = logBox(many(3));
    const before = lines();
    box.push(line(4));
    expect(ids(lines())).toEqual(["m1", "m2", "m3", "m4"]);
    expect(kept(before, lines())).toEqual(["m1", "m2", "m3"]);
  });
  it("at the history's cap the oldest row goes, the rest stay in order", () => {
    const { box, lines } = logBox(many(CHAT_HISTORY));
    const before = lines();
    box.push(line(CHAT_HISTORY + 1));
    expect(ids(lines())).toEqual(box.messages.map((m) => m.id));
    expect(kept(before, lines()).length).toBe(CHAT_HISTORY - 1);
  });
  it("the hint goes with the first line and comes back without any", () => {
    const { box, log, lines } = logBox([]);
    expect(log.children.length).toBe(1);
    box.push(line(1));
    expect(log.children).toEqual(lines());
    box.messages = [];
    expect(lines()).toEqual([]);
    expect(log.querySelectorAll("li.hint").length).toBe(1);
  });
  it("an edit draws only its own row again, in its place", () => {
    const { box, lines } = logBox(many(3));
    const before = lines();
    box.edit({
      id: "m2",
      thread: "owner",
      text: "polished",
      raw: "line 2",
      edited: { at: 1, by: "a", count: 1 },
    });
    expect(ids(lines())).toEqual(["m1", "m2", "m3"]);
    expect(kept(before, lines())).toEqual(["m1", "m3"]);
    expect(lines()[1]!.textContent).toContain("polished");
    // Its mark shows the raw text: again only that row.
    const drawn = lines();
    lines()[1]!.querySelector("button.polished")!.fire("click");
    expect(kept(drawn, lines())).toEqual(["m1", "m3"]);
    expect(lines()[1]!.textContent).toContain("line 2");
  });
  it("a tapped quote or ctx chip opens in its own row", () => {
    const { lines } = logBox([
      line(1),
      { ...line(2), context: { selection: "one\ntwo" }, ctx: { row: 1 } },
    ]);
    const before = lines();
    for (const part of ["button.quote", "button.ctx"]) {
      const chip = () => lines()[1]!.querySelector(part)!;
      expect(chip().getAttribute("aria-expanded")).toBe("false");
      chip().fire("click");
      expect(chip().getAttribute("aria-expanded")).toBe("true");
    }
    expect(kept(before, lines())).toEqual(["m1"]);
  });
  it("the same history again (new objects) keeps every row; a changed or reordered one is right", () => {
    const { box, lines } = logBox(many(3));
    const before = lines();
    box.messages = many(3);
    expect(lines()).toEqual(before);
    expect(kept(before, lines())).toEqual(["m1", "m2", "m3"]);
    box.messages = [line(3), { ...line(1), text: "other" }, line(2)];
    expect(ids(lines())).toEqual(["m3", "m1", "m2"]);
    expect(lines()[1]!.textContent).toContain("other");
  });
  it("an id twice in the history draws two rows, every time", () => {
    for (const text of ["twin", line(1).text]) {
      const { box, lines } = logBox([line(1), { ...line(1), text }, line(2)]);
      for (let i = 0; i < 2; i++) {
        expect(ids(lines())).toEqual(["m1", "m1", "m2"]);
        expect(lines()[1]!.textContent).toContain(text);
        box.messages = [...box.messages];
      }
    }
  });
  it("the channel filter keeps the rows it shows", () => {
    const { box, lines } = logBox(many(4));
    box.channelOf = (m) => ({ label: Number(m.id.slice(1)) % 2 ? "odd" : "even", color: "red" });
    const before = lines();
    box.channelFilter = "even";
    expect(kept(before, lines())).toEqual(["m2", "m4"]);
    box.channelFilter = null;
    expect(ids(lines())).toEqual(["m1", "m2", "m3", "m4"]);
  });
  it("collapsed-count moves on with the lines, on the same rows", () => {
    const { box, lines } = logBox(many(3));
    box.collapsedCount = 2;
    const before = lines();
    box.push(line(4));
    expect(kept(before, lines()).length).toBe(3);
    expect(lines().map((li) => li.classList.contains("older"))).toEqual([true, true, false, false]);
  });

  it("host resolvers are asked on each message: a new answer shows without a setter", () => {
    const { box, lines } = logBox([line(1), { ...line(2), from: "friend" }, line(3)]);
    let name = "Ada";
    let label = "one";
    box.avatarFor = (): Sender => ({ name });
    box.channelOf = () => ({ label, color: "red" });
    box.push(line(5));
    expect(lines()[1]!.textContent).toContain("Ada: ");
    name = "Grace";
    box.push(line(6));
    expect(lines()[1]!.textContent).toContain("Grace: ");
    expect(lines()[0]!.textContent).toContain("【one】");
    label = "two";
    box.push(line(7));
    expect(lines().every((li) => li.textContent.includes("【two】"))).toBe(true);
  });
  it("so does an answer that changes only the letter or a colour", () => {
    const { box, lines } = logBox([line(2)]);
    let who: Sender = { id: "u1", name: "Ada" };
    let color = "red";
    box.avatarFor = () => who;
    box.channelOf = () => ({ label: "one", color });
    const drawn = () => {
      box.messages = [...box.messages];
      const [li] = lines();
      return { li, av: li!.querySelector("span.av")!, tag: li!.querySelector("span.channel")! };
    };
    const first = drawn();
    expect(drawn().li).toBe(first.li);
    // The user's own line is "you" whatever the name is: only the letter tells.
    who = { id: "u1", name: "Bo" };
    const letter = drawn();
    expect([first.av.textContent, letter.av.textContent]).toEqual(["A", "B"]);
    who = { id: "u2", name: "Bo" };
    expect(drawn().av.style.background).not.toBe(letter.av.style.background);
    color = "blue";
    expect(drawn().tag.props["--channel"]).toBe("blue");
  });
  it("with a ctxRenderer the lines that carry ctx are drawn on each message", () => {
    const { box, lines } = logBox([
      line(1),
      { ...line(2), ctx: { row: 1 } },
      { ...line(3), text: '[ctx] {"row":2}' },
    ]);
    let title = "first";
    box.ctxRenderer = () => ({ title });
    const chips = () => lines().map((li) => li.querySelector("button.ctx")?.title);
    expect(chips()).toEqual([undefined, "first", "first"]);
    const before = lines();
    title = "second";
    box.push(line(4));
    expect(chips().slice(0, 3)).toEqual([undefined, "second", "second"]);
    expect(kept(before, lines())).toEqual(["m1"]);
    box.ctxRenderer = null;
    expect(chips()[1]).toBe("#1");
  });
  it("a file's address is asked for on each message", () => {
    const { box, lines } = logBox([
      { ...line(2), attachments: [{ id: "f", name: "a.zip", type: "application/zip", size: 1 }] },
    ]);
    let v = 1;
    (box as unknown as { _files: unknown })._files = { url: () => `/f?v=${v}` };
    box.push(line(4));
    v = 2;
    box.push(line(6));
    expect(lines()[0]!.querySelector("a.fname")!.href).toBe("/f?v=2");
  });
  it("an agentAvatar element changed in place shows on the next message", () => {
    const { box, lines } = logBox([line(1)]);
    const logo = new FakeEl("svg");
    Object.defineProperty(logo, "outerHTML", { get: () => `<svg>${logo.textContent}</svg>` });
    logo.textContent = "A";
    box.agentAvatar = logo as unknown as Element;
    logo.textContent = "B";
    box.push(line(2));
    expect(lines()[0]!.querySelector("span.av")!.textContent).toBe("B");
  });
  it("new strings and a new day draw the rows again", () => {
    const { box, lines } = logBox([{ ...line(1), at: new Date(2026, 0, 1, 9, 5, 7).getTime() }]);
    setSystemTime(new Date(2026, 0, 1, 12));
    box.push(line(2));
    expect(lines()[0]!.title).toBe("09:05:07");
    setSystemTime(new Date(2026, 0, 2, 12));
    box.push(line(3));
    expect(lines()[0]!.title).toBe("2026-01-01 09:05");
    const before = lines();
    (box as unknown as { _strings: object })._strings = { polished: "neu" };
    box.push(line(4));
    expect(kept(before, lines())).toEqual([]);
  });
  afterEach(() => void setSystemTime());
});

describe("an avatar URL that fails", () => {
  afterEach(() => void setSystemTime());
  const logo = "https://host.example.test/logo.png";
  const pics = (lis: FakeEl[]) => lis.map((li) => li.querySelector("img.av")?.src);
  function broken() {
    const b = logBox([line(1), line(3)]);
    b.box.agentAvatar = logo;
    expect(pics(b.lines())).toEqual([logo, logo]);
    for (const li of b.lines()) li.querySelector("img.av")!.fire("error");
    expect(pics(b.lines())).toEqual([undefined, undefined]);
    return b;
  }
  const at = (ms: number) => setSystemTime(new Date(1_800_000_000_000 + ms));

  it("is not asked for again by the next messages, then retried after a few minutes", () => {
    at(0);
    const { box, lines } = broken();
    box.push(line(5));
    at(60_000);
    box.push(line(7));
    expect(pics(lines())).toEqual([undefined, undefined, undefined, undefined]);
    at(5 * 60_000 + 1);
    box.push(line(9));
    expect(pics(lines())).toEqual([logo, logo, logo, logo, logo]);
  });
  it("is retried after a quiet spell with nothing drawn in between", () => {
    at(0);
    const { box, lines } = broken();
    at(5 * 60_000 + 1);
    box.push(line(5));
    expect(pics(lines())).toEqual([logo, logo, logo]);
  });
  it("falls through to the next URL", () => {
    const { box, lines } = logBox([line(1)]);
    box.agentAvatar = [logo, "/b.png"];
    lines()[0]!.querySelector("img.av")!.fire("error");
    expect(pics(lines())).toEqual(["/b.png"]);
    box.push(line(3));
    expect(pics(lines())).toEqual(["/b.png", "/b.png"]);
  });
  it("is retried once back online, or when the avatars are set", () => {
    for (const mend of [
      (b: ChatBox) => (b as unknown as { backOnline(): void }).backOnline(),
      (b: ChatBox) => (b.avatarFor = () => null),
      (b: ChatBox) => (b.userAvatar = "/me.png"),
      (b: ChatBox) => ((b.agentAvatar = null), (b.agentAvatar = logo)),
    ]) {
      const { box, lines } = broken();
      mend(box);
      box.push(line(5));
      expect(pics(lines())).toEqual([logo, logo, logo]);
    }
  });
});

describe("when the log is drawn", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const raf = g.requestAnimationFrame;
  beforeAll(() => void (g.requestAnimationFrame = () => 0));
  afterAll(() => void (g.requestAnimationFrame = raf));
  /** A logBox whose other render steps do nothing, counting how often the log is drawn. */
  function counted(messages: ChatMessage[]) {
    const b = logBox(messages);
    const self = b.box as unknown as Record<string, unknown> & {
      drawLog(): void;
      setOpen(v: boolean): void;
    };
    const proto = ChatBox.prototype as unknown as Record<string, () => void>;
    const settled: string[] = [];
    for (const k of Object.getOwnPropertyNames(proto))
      if (/^render(?!Log$|All$)/.test(k)) self[k] = () => {};
    for (const k of ["write", "fit", "addFloat", "placeFloat", "loadTree", "build"])
      self[k] = () => {};
    self.renderLayout = () => settled.push("layout");
    self.tryRestore = () => settled.push("restore");
    self.style = {};
    let draws = 0;
    self.drawLog = () => (draws++, proto.drawLog!.call(b.box));
    return { ...b, self, settled, draws: () => draws };
  }

  it("minimized, a new line draws nothing; opening draws once, then restores the scroll", () => {
    const { box, self, lines, settled, draws } = counted([line(1), line(2)]);
    self.setOpen(false);
    box.push(line(3));
    box.messages = [...box.messages, line(4)];
    expect(draws()).toBe(0);
    self.restoreTo = { id: "m2", dy: 0 };
    settled.length = 0;
    self.setOpen(true);
    expect(draws()).toBe(1);
    expect(lines().map((li) => li.dataset.id)).toEqual(["m1", "m2", "m3", "m4"]);
    // Again after the layout: only then does the column have a size.
    expect(settled.slice(-2)).toEqual(["layout", "restore"]);
  });
  /** Attaches the box for the first time; returns its listeners on the window. */
  function mount({ box, self }: ReturnType<typeof counted>) {
    const doc = document as unknown as Record<string, unknown>;
    const { addEventListener: onDoc } = doc;
    const { addEventListener: onWin } = g;
    const heard = new Map<string, () => void>();
    doc.addEventListener = () => {};
    g.addEventListener = (type: string, f: () => void) => void heard.set(type, f);
    try {
      self.root = undefined;
      self.attachShadow = () => ({});
      box.connectedCallback();
    } finally {
      doc.addEventListener = onDoc;
      g.addEventListener = onWin;
    }
    return heard;
  }
  it("the first mount draws once", () => {
    const b = counted([line(1)]);
    mount(b);
    expect(b.draws()).toBe(1);
  });
  it("mounted, a failed avatar URL is asked for again once the window is back online", () => {
    const b = counted([line(1)]);
    const heard = mount(b);
    const pic = () => b.lines()[0]!.querySelector("img.av");
    b.box.agentAvatar = "/logo.png";
    pic()!.fire("error");
    b.box.push(line(3));
    expect(pic()).toBeNull();
    heard.get("online")!();
    b.box.push(line(5));
    expect(pic()?.src).toBe("/logo.png");
  });
});

it("the DOM fixture supports default UI-language lookup", () => {
  expect(uiStrings()).toBe(UI_EN);
});
