import { describe, expect, it, spyOn } from "bun:test";
import { type TreeNode, parseTreeDoc } from "../src/state-tree.ts";
import {
  GIVE_UP,
  browserWake,
  liveNote,
  overlayProgress,
  progressFeed,
  progressSocketUrl,
} from "../src/progress-tree.ts";
import { liveTreeSource, watchTree } from "../src/tree.ts";
import {
  OWNER_NODE,
  type ProgressEntry,
  autoNode,
  mergeProgress,
  parseProgressReport,
  progressEvent,
} from "../src/progress.ts";

const MD = `# T

## /words
- [x] Audio prefetch (#291)
- [ ] Swipe @main-lane
  - [ ] Native fix

## @owner — your to-do
- [ ] (!) Something @owner
`;

const entry = (b: Record<string, unknown>, at = 1): ProgressEntry =>
  mergeProgress(
    undefined,
    parseProgressReport({ task: "t", status: "doing", agent: "a", ...b }) as never,
    at,
  );
const find = (nodes: TreeNode[], ...titles: string[]): TreeNode | undefined => {
  let n: TreeNode | undefined;
  let list = nodes;
  for (const t of titles) {
    n = list.find((c) => c.title === t);
    if (!n) return undefined;
    list = n.children;
  }
  return n;
};

/** The titles, each indented by its depth. */
const outline = (n: TreeNode, depth = 0): string[] =>
  n.children.flatMap((c) => ["  ".repeat(depth) + c.title, ...outline(c, depth + 1)]);

describe("overlayProgress", () => {
  it("updates outline nodes by path and adds what is missing", () => {
    const base = parseTreeDoc(MD, { repo: "o/r" });
    const out = overlayProgress(
      base,
      [
        entry({ id: "/words/swipe", pct: 40, eta: "15m", pr: 310, note: "halfway" }),
        entry({ id: "/words/swipe/native", status: "done" }),
        entry({ id: "/words/new/deep", task: "Deep", kind: "feedback", needs: "look" }),
        entry({
          id: "/_infra/x",
          task: "X",
          kind: "decision",
          link: "https://e.x/1",
          action: "run #5",
        }),
        autoNode("/_infra", "a", 1),
        autoNode(OWNER_NODE, "a", 1),
        entry({ id: `${OWNER_NODE}/x`, kind: "approval", ref: "/words/swipe", task: "OK it" }),
        entry({ id: "loose-one", task: "Loose" }),
        entry({ id: "loose-two", task: "Loose" }),
      ],
      { repo: "o/r" },
    );
    expect(base.children[0]!.children[1]!.status).toBe("open"); // input unchanged
    const swipe = find(out.children, "/words", "Swipe")!;
    expect(swipe).toMatchObject({
      status: "doing",
      needsOwner: true,
      assignee: { type: "agent", name: "a" },
      note: "40% · ETA 15m · halfway",
    });
    expect(swipe.links.map((l) => l.url)).toContain("https://github.com/o/r/pull/310");
    expect(find(out.children, "/words", "Swipe", "Native fix")!.done).toBe(true);
    expect(find(out.children, "/words", "new", "Deep")).toMatchObject({ needsOwner: true });
    const x = find(out.children, "/_infra", "X")!;
    expect(x.action).toBe("run #5");
    expect(x.links.map((l) => l.url)).toEqual(["https://e.x/1", "https://github.com/o/r/pull/5"]);
    expect(find(out.children, "@owner — your to-do", "OK it")).toBeDefined();
    expect(find(out.children, "Live")!.children).toHaveLength(1);
    // A done node no longer waits on the owner.
    const done = overlayProgress(parseTreeDoc("## /a\n- [ ] (!) b"), [
      entry({ id: "/a/b", status: "done" }),
    ]);
    expect(find(done.children, "/a", "(!) b") ?? find(done.children, "/a", "b")).toMatchObject({
      done: true,
    });
    expect(find(done.children, "/a", "b")!.needsOwner).toBeUndefined();
    // A note joins the outline's own.
    const noted = overlayProgress(parseTreeDoc("## /a\n- [ ] b\n  own note"), [
      entry({ id: "/a/b", pct: 5 }),
    ]);
    expect(find(noted.children, "/a", "b")!.note).toBe("5%\nown note");
  });

  it("puts slug ids under a configurable heading", () => {
    const out = overlayProgress(parseTreeDoc(MD), [entry({ id: "s1", task: "S" })], {
      liveTitle: "Agents",
    });
    expect(find(out.children, "Agents", "S")).toBeDefined();
    expect(liveNote(entry({ id: "n", needs: "ok" }))).toBe("needs: ok");
  });

  it("keeps a node's children under it when its title does not match its path", () => {
    const out = overlayProgress(parseTreeDoc("## /words"), [
      entry({ id: "/words/prefetch", task: "Speed up loading", pct: 40 }),
      entry({ id: "/words/prefetch/cache", task: "Cache the list" }),
      entry({ id: "/words/prefetch/index", task: "Add an index" }),
      // A sibling whose title starts with that segment takes none of them.
      entry({ id: "/words/other", task: "Prefetch, part two" }),
      // A segment no title can answer to: slugs have no dots.
      entry({ id: "/docs/v1.2/intro", task: "Intro" }),
      entry({ id: "/docs/v1.2/setup", task: "Setup" }),
      // "v1.2" reads as v1-2, but that id has its own node.
      entry({ id: "/docs/v1-2", task: "Older notes" }),
      entry({ id: "/docs/v1-2/faq", task: "Questions" }),
    ]);
    expect(outline(out)).toEqual([
      "/words",
      "  Speed up loading",
      "    Cache the list",
      "    Add an index",
      "  Prefetch, part two",
      "/docs",
      "  Older notes",
      "    Questions",
      "  v1.2",
      "    Intro",
      "    Setup",
    ]);
    expect(find(out.children, "/words", "Speed up loading")!.note).toBe("40%");
  });

  it("shows each added entry as its own node, whatever words their titles share", () => {
    // "Deploy notes" answers to no other entry's id, not even to `deploy`.
    const out = overlayProgress(parseTreeDoc(""), [
      entry({ id: "/app/release", task: "Ship version two" }),
      entry({ id: "/app/release/notes", task: "Deploy notes", needs: "ok", kind: "approval" }),
      entry({ id: "/app/release/deploy", task: "Upload the build", status: "done" }),
      entry({ id: "notes", task: "Deploy notes" }),
      entry({ id: "deploy", task: "Upload the build" }),
    ]);
    expect(outline(out)).toEqual([
      "Live",
      "  Deploy notes",
      "  Upload the build",
      "/app",
      "  Ship version two",
      "    Deploy notes",
      "    Upload the build",
    ]);
    const [notes, deploy] = find(out.children, "/app", "Ship version two")!.children;
    expect(notes).toMatchObject({ needsOwner: true, done: false, note: "needs: ok" });
    expect(deploy).toMatchObject({ done: true });
    expect(deploy!.needsOwner).toBeUndefined();
    // Two names of one outline item: its entries stay apart, plain structure is shared.
    const two = overlayProgress(parseTreeDoc("## /app\n- [ ] Swipe left"), [
      entry({ id: "/app/swipe/tests", task: "Unit tests" }),
      entry({ id: "/app/swipe-left/tests", task: "Browser tests" }),
      entry({ id: "/app/swipe/ideas/one", task: "Faster" }),
      entry({ id: "/app/swipe-left/ideas/two", task: "Smoother" }),
    ]);
    expect(outline(two)).toEqual([
      "/app",
      "  Swipe left",
      "    Unit tests",
      "    Browser tests",
      "    ideas",
      "      Faster",
      "      Smoother",
    ]);
  });

  it("gives a node to the first outline title that answers, by its first word or as a whole", () => {
    const base = parseTreeDoc(
      "## /a\n- [ ] Swipe left\n- [ ] swipe\n- [ ] Left swipe\n- [ ] left-swipe\n- [ ] 日本語\n",
    );
    const before = structuredClone(base);
    const out = overlayProgress(base, [
      entry({ id: "/a/new/deep", task: "Deep" }), // before its parent
      entry({ id: "/a/swipe", pct: 1 }),
      entry({ id: "/a/left-swipe", pct: 2 }),
      entry({ id: "/a/new", task: "New one" }),
    ]);
    expect(outline(out)).toEqual([
      "/a",
      "  Swipe left",
      "  swipe",
      "  Left swipe",
      "  left-swipe",
      "  日本語",
      "  New one",
      "    Deep",
    ]);
    expect(find(out.children, "/a", "Swipe left")!.note).toBe("1%");
    expect(find(out.children, "/a", "Left swipe")!.note).toBe("2%");
    expect(base).toEqual(before);
  });

  it("does not take a slug id for a path under a page named like the heading", () => {
    const out = overlayProgress(parseTreeDoc(""), [
      entry({ id: "sync", task: "Copy the files" }),
      entry({ id: "/live/sync", task: "Redraw at once" }),
    ]);
    expect(outline(out)).toEqual(["Live", "  Copy the files", "  Redraw at once"]);
    // Nor a path for the heading, when the heading's own title has a slash.
    const rows = [
      entry({ id: "sync", task: "Copy the files" }),
      entry({ id: "/ci/cd", task: "Release job", needs: "ok", kind: "approval" }),
    ];
    const ci = overlayProgress(parseTreeDoc(""), rows, { liveTitle: "CI/CD" });
    expect(outline(ci)).toEqual(["CI/CD", "  Copy the files", "/ci", "  Release job"]);
    expect(ci.children[0]!.needsOwner).toBeUndefined();
  });

  it("reads each title a fixed number of times, however many siblings it has", () => {
    const slugs = (n: number) => {
      const base = parseTreeDoc("## /a\n" + "- [ ] outline item\n".repeat(n));
      const rows = Array.from({ length: n }, (_, i) =>
        entry({ id: `/a/task-${i}`, task: `Work item ${i}` }),
      );
      const lower = spyOn(String.prototype, "toLowerCase");
      try {
        overlayProgress(base, rows);
        return lower.mock.calls.length;
      } finally {
        lower.mockRestore();
      }
    };
    const [a, b, c] = [slugs(100), slugs(200), slugs(300)];
    expect(a).toBeGreaterThan(0);
    expect(c - b).toBe(b - a);
  });

  it("turns an http URL into the socket's", () => {
    expect(progressSocketUrl("https://h/api/progress")).toBe("wss://h/api/progress");
    expect(progressSocketUrl("/api/progress", "http://h:1/page")).toBe("ws://h:1/api/progress");
    expect(progressSocketUrl("wss://h/p")).toBe("wss://h/p");
  });
});

class FakeSock {
  sent: string[] = [];
  send(d: string) {
    this.sent.push(d);
  }
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  closed = false;
  close() {
    this.closed = true;
  }
}

describe("liveTreeSource", () => {
  const make = (base: () => string | Promise<string> = () => MD) => {
    const socks: FakeSock[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    let wake: (() => void) | null = null;
    const updates: { nodes: TreeNode[]; live?: boolean }[] = [];
    const errors: unknown[] = [];
    const feed = progressFeed({
      url: "wss://h/p",
      socket: () => {
        const s = new FakeSock();
        socks.push(s);
        return s;
      },
      setTimeout: (fn, ms) => timers.push({ fn, ms }),
      clearTimeout: () => {},
      onWake: (fn) => {
        wake = fn;
        return () => (wake = null);
      },
    });
    const src = liveTreeSource({ base, progress: feed, repo: "o/r" }) as {
      subscribe: (
        u: (v: unknown, m?: { live?: boolean }) => void,
        e?: (x: unknown) => void,
      ) => () => void;
    };
    const off = src.subscribe(
      (v, m) => updates.push({ nodes: (v as TreeNode).children, live: m?.live }),
      (e) => errors.push(e),
    );
    return { socks, timers, updates, errors, off, feed, wake: () => wake?.() };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("pushes the outline, then the overlay on every message", async () => {
    const h = make();
    await flush();
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]!.live).toBe(false);
    const s = h.socks[0]!;
    expect(h.feed.resolve("/x")).toBe(false); // not open yet
    s.onopen?.({});
    expect(h.feed.resolve("/x", "ok")).toBe(true);
    expect(JSON.parse(s.sent[0]!)).toEqual({ type: "resolve", id: "/x", note: "ok" });
    s.onmessage?.({ data: "junk" });
    expect(h.updates).toHaveLength(1);
    const e = entry({ id: "/words/swipe", pct: 10 });
    s.onmessage?.({ data: JSON.stringify({ type: "snapshot", entries: [e], log: [] }) });
    s.onmessage?.({ data: JSON.stringify(progressEvent({ ...e, pct: 20, at: 2 })) });
    expect(h.updates.at(-1)!.live).toBe(true);
    expect(find(h.updates.at(-1)!.nodes, "/words", "Swipe")!.note).toBe("20%");
    // Lost: not live any more, one reconnect scheduled with backoff.
    s.onclose?.({});
    expect(h.updates.at(-1)!.live).toBe(false);
    expect(h.timers.map((t) => t.ms)).toEqual([1000]);
    s.onclose?.({}); // a second close of the same socket is nothing
    h.timers[0]!.fn();
    expect(h.socks).toHaveLength(2);
    h.wake(); // already connected: nothing
    expect(h.socks).toHaveLength(2);
    h.socks[1]!.onerror?.({});
    expect(h.socks[1]!.closed).toBe(true);
    expect(h.timers.at(-1)!.ms).toBe(2000);
    h.off();
    h.timers.at(-1)!.fn();
    expect(h.socks).toHaveLength(2);
  });

  it("gives up after GIVE_UP failures until a wake, and reports a base that fails", async () => {
    const h = make(() => Promise.reject(new Error("HTTP 404")));
    await flush();
    expect(String(h.errors[0])).toContain("404");
    for (let i = 0; i <= GIVE_UP; i++) {
      h.socks.at(-1)!.onclose?.({});
      if (i < GIVE_UP) h.timers.at(-1)!.fn();
    }
    expect(h.timers).toHaveLength(GIVE_UP);
    expect(h.timers.at(-1)!.ms).toBe(60_000);
    const n = h.socks.length;
    h.wake();
    expect(h.socks).toHaveLength(n + 1);
    h.off();
    h.socks.at(-1)!.onclose?.({});
  });
});

describe("browserWake", () => {
  it("wakes on online and on a visible tab, and unhooks", () => {
    const on = new Map<string, () => void>();
    const target = {
      addEventListener: (k: string, f: () => void) => on.set(k, f),
      removeEventListener: (k: string) => on.delete(k),
    };
    const g = globalThis as Record<string, unknown>;
    const saved = [g.window, g.document];
    g.window = target;
    g.document = { ...target, visibilityState: "visible" };
    let n = 0;
    const off = browserWake(() => n++);
    on.get("online")!();
    on.get("visibilitychange")!();
    expect(n).toBe(2);
    off();
    expect(on.size).toBe(0);
    [g.window, g.document] = saved;
  });
});

describe("liveTreeSource with other bases", () => {
  it("overlays every push of a feed base, and takes a URL or feed options", () => {
    let pushBase: ((v: string) => void) | undefined;
    const roots: TreeNode[] = [];
    const lives: boolean[] = [];
    const listeners: ((v: { rows: ProgressEntry[]; log: never[] }, live: boolean) => void)[] = [];
    const stop = watchTree(
      liveTreeSource({
        base: {
          subscribe: (u) => {
            pushBase = u;
            return () => (pushBase = undefined);
          },
        },
        progress: {
          subscribe: (f) => {
            listeners.push(f);
            return () => listeners.pop();
          },
          resolve: () => false,
        },
      }),
      {},
      (r, live) => {
        roots.push(r);
        lives.push(live);
      },
      () => {},
    );
    listeners[0]!({ rows: [entry({ id: "/a/b", task: "B" })], log: [] }, true);
    expect(roots).toHaveLength(0); // no base yet
    pushBase!("## /a\n- [ ] b");
    expect(find(roots.at(-1)!.children, "/a", "b")!.status).toBe("doing");
    expect(lives.at(-1)).toBe(true);
    pushBase!("## /a\n- [ ] b\n- [ ] c");
    expect(roots.at(-1)!.children[0]!.children).toHaveLength(2);
    stop();
    expect(pushBase).toBeUndefined();
    expect(listeners).toHaveLength(0);
  });

  it("does nothing on wake outside a browser", () => {
    const off = browserWake(() => {});
    off();
  });
});
