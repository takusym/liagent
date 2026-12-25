import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { ChatBox } from "../src/box.ts";
import { type ProgressEntry, mergeProgress, parseProgressReport } from "../src/progress.ts";
import { type NavIndex, type TreeNavState, treeNav } from "../src/tree-nav.ts";
import { TREE_STRINGS_EN, type TreeSource, liveTreeSource } from "../src/tree.ts";
import { UI_EN } from "../src/ui-strings.ts";
import { FakeEl, installFakeDocument } from "./fake-dom.ts";

installFakeDocument();

const g = globalThis as unknown as Record<string, unknown>;
const raf = g.requestAnimationFrame;
beforeAll(() => void (g.requestAnimationFrame = () => 0));
afterAll(() => void (g.requestAnimationFrame = raf));

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A mounted box that draws only its tree, counting how often; and its frontier's updates. */
function treeBox(source?: TreeSource) {
  const box = new ChatBox();
  const self = box as unknown as {
    nav: TreeNavState;
    navIx: { ix: NavIndex };
    renderTree(): void;
    loadTree(): void;
    [k: string]: unknown;
  };
  const tbody = new FakeEl("div");
  const n = { draws: 0, frontier: 0 };
  const draw = tbody.replaceChildren.bind(tbody);
  tbody.replaceChildren = (...c) => (n.draws++, draw(...c));
  for (const k of ["Layout", "Menu", "Actions", "FileList", "Presence"])
    self[`render${k}`] = () => {};
  self.renderFrontier = () => n.frontier++;
  box.treeSource = source;
  // As connectedCallback does.
  Object.assign(self, { root: {}, isConnected: true, els: { tbody, column: new FakeEl("div") } });
  self.renderTree();
  self.loadTree();
  return {
    box,
    n,
    text: () => tbody.textContent,
    focus: () => tbody.querySelectorAll("button[data-focus]").map((b) => b.textContent),
    focusId: () => self.nav.focusId,
    tap: (id: string) =>
      void (self.nav = treeNav(self.navIx.ix, self.nav, { type: "tapChip", id })),
  };
}

/** A progress feed driven by hand: `hub(...tasks)` is a snapshot to the newest subscriber. */
function liveSource(base: TreeSource = () => []) {
  const readers: ((view: { rows: ProgressEntry[]; log: never[] }, live: boolean) => void)[] = [];
  const source = liveTreeSource({
    base,
    progress: {
      subscribe: (f) => {
        readers.push(f);
        return () => {};
      },
      resolve: () => false,
    },
  });
  const row = (task: string) =>
    mergeProgress(
      undefined,
      parseProgressReport({ id: `/${task}`, task, status: "doing", agent: "a" }) as never,
      1,
    );
  const hub = (...tasks: string[]) => readers.at(-1)!({ rows: tasks.map(row), log: [] }, true);
  return { source, readers, hub };
}

describe("the box's state tree", () => {
  it("opened again, keeps the last nodes and the focus until the new snapshot", async () => {
    const { source, readers, hub } = liveSource();
    const b = treeBox(source);
    await flush();
    hub("one", "two", "three");
    b.box.setTree(true);
    await flush();
    hub("one", "two", "three");
    b.tap("1");
    b.box.setTree(false);

    b.box.setTree(true);
    expect(readers).toHaveLength(3); // loaded again: a socket that died unnoticed is replaced
    expect(b.text()).toContain("three");
    await flush(); // the base is back, the hub not yet
    expect(b.text()).toContain("three");
    expect(b.focus().join()).toContain("two");
    hub("one", "two");
    expect(b.text()).not.toContain("three");
    expect(b.focusId()).toBe("1");
    hub("one"); // the focused node is gone
    expect(b.focusId()).toBe("0");
    hub();
    expect(b.text()).toBe(TREE_STRINGS_EN.empty);
  });

  it("closed, is not drawn, only its frontier; opening draws the newest", async () => {
    const { source, hub } = liveSource();
    const b = treeBox(source);
    await flush();
    const before = b.n.frontier;
    hub("one");
    hub("one", "two");
    expect(b.n).toEqual({ draws: 0, frontier: before + 2 });
    b.box.setTree(true);
    expect(b.n.draws).toBe(1);
    expect(b.text()).toContain("two");
  });

  it("loads a function again on each opening, and says why it failed", async () => {
    let answer = Promise.withResolvers<string>();
    const b = treeBox(() => answer.promise);
    b.box.setTree(true);
    expect(b.text()).toBe(TREE_STRINGS_EN.loading);
    answer.reject(new Error("HTTP 404"));
    await flush();
    const failed = `${TREE_STRINGS_EN.failed} (HTTP 404)`;
    expect(b.text()).toBe(failed);
    b.box.setTree(false);
    answer = Promise.withResolvers();
    b.box.setTree(true);
    expect(b.text()).toBe(failed);
    answer.resolve("## /words");
    await flush();
    expect(b.text()).toContain("/words");
    b.box.treeSource = undefined;
    expect(b.text()).toBe(UI_EN.noTreeSource);
  });
});
