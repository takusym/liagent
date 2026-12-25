import { describe, expect, it } from "bun:test";
import { ChatBox } from "../src/box.ts";
import { UI_EN } from "../src/ui-strings.ts";
import { FakeEl, installFakeDocument } from "./fake-dom.ts";

installFakeDocument();

describe("the open menu", () => {
  it("is rebuilt when the connection goes or comes back, not on each retry in between", () => {
    const box = new ChatBox();
    box.live = true;
    const menu = new FakeEl("div");
    const els: Record<string, FakeEl> = { menu };
    for (const k of ["dot", "bar", "unread", "mark"]) els[k] = new FakeEl("div");
    Object.assign(box, {
      root: {},
      els,
      panel: "menu",
      hasAttribute: (k: string) => k === "no-echo-toggle",
      renderPlaceholder() {},
    });
    const button = () => menu.querySelector("button");
    const status = () => menu.querySelector("span.status")?.textContent;

    box.chat.set({ status: "offline" });
    expect(status()).toBe(UI_EN.statusReconnecting);
    const focused = button();
    expect(focused === null).toBe(false);
    for (let i = 0; i < 3; i++) {
      box.chat.set({ status: "connecting" });
      box.chat.set({ status: "offline" });
    }
    expect(button() === focused).toBe(true); // the same element, so focus stays
    box.chat.set({ status: "live" });
    expect(status()).toBe(UI_EN.statusAgentOffline);
  });
});
