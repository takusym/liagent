import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grantStore } from "../src/grants.ts";

// The history a hub sends after a resume: only `edit --last` reads it, so the
// other commands ask for none (?history=0) and never wait for it. The hub here
// is scripted: a new one honours the parameter, an old one always sends it.

type Msg = Record<string, unknown> & { type?: string };
const LINES: Msg[] = [
  { id: "v1", from: "owner", text: "one", source: "stt", at: 1 },
  { id: "v2", from: "owner", text: "two", source: "stt", at: 2 },
  { id: "r1", from: "agent", text: "ok", at: 3 },
];
/** Well under the 5 s the CLI once waited for a history, well over a run (about 0.1 s). */
const PROMPT_MS = 4_000;

let server: ReturnType<typeof Bun.serve<{ history: string | null }>>;
let old = false;
let asked: (string | null)[] = [];
let received: Msg[] = [];

beforeAll(() => {
  server = Bun.serve<{ history: string | null }>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const history = new URL(req.url).searchParams.get("history");
      if (srv.upgrade(req, { data: { history } })) return undefined;
      return new Response("ws only", { status: 426 });
    },
    websocket: {
      open(ws) {
        const send = (m: unknown) => ws.send(JSON.stringify(m));
        asked.push(ws.data.history);
        send({ type: "approved", until: Date.now() + 3_600_000, pages: "all", resumed: true });
        if (old || ws.data.history !== "0") send({ type: "history", messages: LINES });
      },
      message(ws, data) {
        const m = JSON.parse(String(data)) as Msg;
        const send = (x: unknown) => ws.send(JSON.stringify(x));
        received.push(m);
        if (m.type === "say") send({ type: "said", id: "s1" });
        if (m.type === "edit") send({ type: "edited", id: m.id });
        if (m.type === "grant") send({ type: "granted" });
        if (m.type === "eval") {
          send({ type: "sent", id: "e1", delivered: 1 });
          send({ type: "result", id: "e1", ok: true, value: "2" });
        }
      },
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  asked = [];
  received = [];
});

/** One CLI run that resumes a saved grant (async: the scripted hub lives in this process). */
async function run(...a: string[]) {
  const hub = `http://127.0.0.1:${server.port}`;
  const file = join(mkdtempSync(join(tmpdir(), "liagent-history-")), "grants.json");
  const grants = grantStore(file, false);
  for (const scope of ["chat", "eval"] as const)
    grants.save(hub, scope, "t".repeat(64), Date.now() + 3_600_000);
  const t = performance.now();
  const p = Bun.spawn(["bun", "src/cli.ts", ...a], {
    env: { ...process.env, LIAGENT_HUB: hub, LIAGENT_GRANTS: file },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out] = await Promise.all([p.exited, new Response(p.stdout).text()]);
  return { code, out, ms: performance.now() - t };
}

for (const [name, isOld] of [
  ["a hub that knows ?history=0", false],
  ["an older hub that sends the history anyway", true],
] as const)
  describe(`the CLI on ${name}`, () => {
    beforeEach(() => {
      old = isOld;
    });
    const commands: Record<string, string[]> = {
      say: ["say", "hi"],
      reply: ["reply", "hi"],
      busy: ["busy"],
      grant: ["grant", "--from", "/a", "--to", "/b"],
      eval: ["eval", "1+1"],
      pair: ["pair"],
      "edit <id>": ["edit", "v2", "Two."],
    };
    for (const [what, argv] of Object.entries(commands))
      it(`${what} asks for no history and exits as soon as it is done`, async () => {
        const r = await run(...argv);
        expect(r.code).toBe(0);
        expect(asked).toEqual(["0"]);
        expect(received).toHaveLength(what === "pair" ? 0 : 1);
        if (what === "eval") expect(JSON.parse(r.out)).toMatchObject([{ ok: true, value: "2" }]);
        expect(r.ms).toBeLessThan(PROMPT_MS);
      }, 15_000);

    it("edit --last still gets the history, and polishes the user's latest line", async () => {
      const r = await run("edit", "--last", "Two.");
      expect(r.code).toBe(0);
      expect(asked).toEqual([null]);
      expect(received).toEqual([{ type: "edit", id: "v2", text: "Two." }]);
    });
  });
