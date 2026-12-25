import { describe, expect, it } from "bun:test";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import pkg from "../package.json";

// The standalone files (dist/liagent*.js), as package.json's build makes them:
// one `bun build` per file, so nothing of one is left in another.
const root = join(import.meta.dir, "..");
async function bundle(entry: string) {
  const out = await Bun.build({
    entrypoints: [join(root, "src", entry)],
    target: "browser",
    format: "esm",
    minify: true,
  });
  const code = await out.outputs[0]!.text();
  const mod = (await import(
    `data:text/javascript;base64,${btoa(unescape(encodeURIComponent(code)))}`
  )) as Record<string, unknown>;
  return { code, mod, gz: gzipSync(code).length };
}

describe("the standalone files", () => {
  it("liagent-box.js has the box, the hub client, the actions and the protocol, and no mic or voice", async () => {
    const [box, full] = [await bundle("liagent-box.ts"), await bundle("browser.ts")];
    const names = Object.keys(box.mod);
    expect(names).toEqual(
      expect.arrayContaining([
        "ChatBox",
        "defineChatBox",
        "connectHub",
        "fileAction",
        "mediaAction",
        "memoryFiles",
        "pageSelection",
        "selectionAction",
        ...Object.keys(await import("../src/protocol.ts")),
      ]),
    );
    // A page can move between the two files: every name is in liagent.js too.
    expect(names.filter((n) => !(n in full.mod))).toEqual([]);
    expect(box.code).not.toContain("getUserMedia");
    expect(box.code).not.toContain("__liagentVoice");
    expect(box.gz).toBeLessThan(full.gz * 0.8);
  });

  it("liagent-mic.js and liagent-voice.js export what liagent/mic and liagent/voice do, without the box", async () => {
    for (const [entry, src] of [
      ["liagent-mic.ts", "../src/mic-button.ts"],
      ["liagent-voice.ts", "../src/voice.ts"],
    ] as const) {
      const b = await bundle(entry);
      expect(Object.keys(b.mod).sort()).toEqual(Object.keys(await import(src)).sort());
      expect(b.gz).toBeLessThan(20_000);
    }
  });

  it("separate files share the page's mic session and voice", async () => {
    const g = globalThis as Record<string, unknown>;
    const had = { m: g.__liagentMic, v: g.__liagentVoice, a: g.__liagentPageAudio };
    const [mic, voice, full] = [
      (await bundle("liagent-mic.ts")).mod,
      (await bundle("liagent-voice.ts")).mod,
      (await bundle("browser.ts")).mod,
    ] as Record<string, (o?: unknown) => unknown>[];
    try {
      expect(mic!.pageAudio!()).toBe(voice!.pageAudio!());
      expect(mic!.micSession!({})).toBe(full!.micSession!({}));
    } finally {
      for (const [k, v] of Object.entries({
        __liagentMic: had.m,
        __liagentVoice: had.v,
        __liagentPageAudio: had.a,
      }))
        if (v === undefined) delete g[k];
        else g[k] = v;
    }
  });

  it("each is built, exported and in CI's package check", async () => {
    const ci = await Bun.file(join(root, ".github/workflows/ci.yml")).text();
    const exports = pkg.exports as Record<string, unknown>;
    for (const f of ["liagent.js", "liagent-box.js", "liagent-mic.js", "liagent-voice.js"]) {
      expect(exports[`./${f}`]).toBe(`./dist/${f}`);
      expect(ci).toMatch(new RegExp(`for f in [^;]* ${f.replace(".", "\\.")}[ ;]`));
    }
    expect(pkg.scripts.build).toContain("bun run build:parts");
    for (const p of ["box", "mic", "voice"])
      expect(pkg.scripts["build:parts"]).toContain(`bun build src/liagent-${p}.ts --outdir dist`);
  });
});
