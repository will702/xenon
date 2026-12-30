import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { charter } from "../packages/runner/charter.ts";
import { rea } from "../packages/runner/rea.ts";
import { available, here, openSandbox, type Command, type Result, type Sandbox } from "../packages/runner/sandbox.ts";
import { browser, hands, images, present, servers } from "../packages/runner/servers.ts";

const problem = await available();
const tops: string[] = [];
afterEach(() => tops.splice(0).forEach((t) => rmSync(t, { recursive: true, force: true })));
/** A home of its own, with a `mcp.json` when one is given. */
const home = (file?: string) => {
  const d = mkdtempSync(join(tmpdir(), "xenon-servers-"));
  tops.push(d);
  if (file !== undefined) writeFileSync(join(d, "mcp.json"), file);
  return d;
};
const made = (intensity: "standard" | "intrusive") =>
  charter.parse({
    version: 1, name: "Shop spring", targets: [{ kind: "host", host: "shop.example.com" }], intensity, rps: 10, minutes: 30, excludedPaths: [],
    authorization: { basis: "authorized", holder: "Acme Ltd", reference: "Contract 42", until: "2999-01-01" }, engine: "xenon", report: "import",
  });

it("names each server's image as mcp.json says, and lets the file say nothing else", () => {
  expect(images(home())).toEqual({ chrome: "xenon/chrome:1.17.0", rea: "xenon/rea:7.2.0" });
  expect(Object.values(servers).map((s) => s.image)).toEqual(["xenon/chrome:1.17.0", "xenon/rea:7.2.0"]);
  expect(images(home(JSON.stringify({ chrome: { image: "registry.example.com:5000/xenon/chrome@sha256:" + "a".repeat(64) } })))).toEqual({
    chrome: "registry.example.com:5000/xenon/chrome@sha256:" + "a".repeat(64),
    rea: "xenon/rea:7.2.0",
  });
  // Not JSON, not an image name, a server nobody has heard of, or anything more than an image.
  for (const bad of [
    "{",
    '{"chrome": {"image": "xenon/chrome:1.17.0", "command": "sh"}}',
    '{"chrome": {"image": "--privileged"}}',
    '{"chrome": {"image": "xenon/chrome; rm -rf /"}}',
    '{"artex": {"image": "x/y:1"}}',
    '{"chrome": "xenon/chrome:1.17.0"}',
  ])
    expect(() => images(home(bad)), bad).toThrow("mcp.json");
});

it("says which servers this machine can start by looking for their images, and asks for nothing", async () => {
  const seen: string[] = [];
  const look = async (image: string) => (seen.push(image), image === "xenon/chrome:1.17.0");
  expect(await present(home(), look)).toEqual(["chrome"]);
  expect(seen).toEqual(["xenon/chrome:1.17.0", "xenon/rea:7.2.0"]);
});

it("starts the browser behind the engagement's proxy, caged, and at standard with nothing that sends input", async () => {
  const kill = vi.fn(async () => {});
  const serve = vi.fn(async (_c: unknown) => ({ command: ["docker", "run", "-i", "xenon/chrome:1.17.0"], kill }));
  for (const intensity of ["standard", "intrusive"] as const) {
    const b = await browser({ proxy: "http://172.18.0.3:3128", serve } as never, made(intensity), "xenon/chrome:1.17.0");
    expect(b.server).toMatchObject({ name: "chrome", command: ["docker", "run", "-i", "xenon/chrome:1.17.0"] });
    expect(serve).toHaveBeenLastCalledWith({ image: "xenon/chrome:1.17.0", command: expect.any(Array) });
    const argv = (serve.mock.calls.at(-1)![0] as { command: string[] }).command;
    expect(argv[0]).toBe("chrome-devtools-mcp");
    const text = argv.join(" ");
    // Its network is the engagement's: the proxy is the only way out, and it is told so by hand.
    expect(text).toContain("--proxyServer http://172.18.0.3:3128");
    expect(text).toContain("--headless --isolated");
    // Chrome's own sandbox cannot start in the cage, so the cage is its boundary.
    expect(text).toContain("--chromeArg=--no-sandbox");
    // Nothing of the target goes to anyone else, and the browser opens no file of its own.
    expect(text).toContain("--no-usage-statistics");
    expect(text).toContain("--no-performance-crux");
    expect(text).toContain("--no-file-navigations");
    expect(text).not.toMatch(/--browserUrl|--wsEndpoint|--autoConnect|--channel|--userDataDir|--allowUnrestrictedPaths|--categoryExtensions|--categoryNetworkMocks/);
    // At standard the server is not even offered input, or a script run in the page.
    expect(text.includes("--categoryInput=false")).toBe(intensity === "standard");
    expect(text.includes("--no-javascript-evaluation")).toBe(intensity === "standard");
    // Looking is standard. What sends the target input, or runs a script in its page, is intrusive.
    for (const t of hands) expect(b.server.least!(t), t).toBe("intrusive");
    for (const t of ["navigate_page", "take_snapshot", "take_screenshot", "list_network_requests", "list_console_messages"]) expect(b.server.least!(t), t).toBe("standard");
    // What is offered at all is the policy's to say: no file ever goes to the target, and nothing nobody listed.
    expect(b.server.allow("upload_file")).toBe(false);
    expect(b.server.allow("click_at")).toBe(false);
    expect(b.server.allow("open_devtools")).toBe(false);
    expect(b.server.allow("navigate_page")).toBe(true);
    expect(b.server.allow("evaluate_script")).toBe(true);
    await b.kill();
    expect(kill).toHaveBeenCalledTimes(intensity === "standard" ? 1 : 2);
  }
});

/** A sandbox for the REA command's tests: it remembers what it was filled with, asked to read, and run. */
const fakeRea = (answer: (c: Command) => Result, evidence?: string) => {
  const state = { filled: [] as Buffer[], wrote: [] as string[], ran: [] as Command[], read: [] as string[], closed: 0, opened: 0 };
  const sandbox = {
    fill: async (tar: Buffer) => void state.filled.push(tar),
    write: async (path: string) => void state.wrote.push(path),
    run: async (c: Command) => (state.ran.push(c), answer(c)),
    read: async (path: string) => (state.read.push(path), evidence === undefined ? undefined : Buffer.from(evidence)),
    close: async () => void state.closed++,
  } as unknown as Sandbox;
  const open = (async () => (state.opened++, sandbox)) as unknown as typeof openSandbox;
  return { state, open };
};

it("reads a program in a sandbox that has no network, and brings back what REA answered", async () => {
  const f = fakeRea(() => ({ code: 0, output: '{"operation":"binary_overview","procedures":184}\n' }));
  const out = await rea("packages/runner/rea.ts", home(), { image: "xenon/rea:test", look: async () => true, open: f.open });
  expect(out).toEqual({ summary: '{"operation":"binary_overview","procedures":184}\n' });
  expect(f.state.ran).toHaveLength(1);
  // The program goes in as it stands, and REA is pointed at it by name, as an argument.
  const tar = f.state.filled[0];
  const names = Array.from({ length: Math.floor(tar.length / 512) }, (_, i) => tar.subarray(i * 512, i * 512 + 100).toString().replace(/\0.*$/, ""));
  expect(names).toContain("rea.ts");
  // Nothing of the machine's own goes with it: not a Mac's file of extended attributes.
  expect(names.some((n) => n.startsWith("._"))).toBe(false);
  expect(f.state.ran[0]).toMatchObject({ image: "xenon/rea:test", command: ["rea", "analyze", "/work/rea.ts", "--json"], report: true, ms: 30 * 60000 });
  expect(f.state.ran[0].network).toBeUndefined();
  expect(f.state.read).toEqual([]);
  expect(f.state.closed).toBe(1);
});

it("for an application, keeps REA's whole analysis beside the summary it printed", async () => {
  const f = fakeRea(() => ({ code: 0, output: '{"summary":true}' }), '{"whole":true}');
  const out = await rea("docker", home(), { image: "xenon/rea:test", look: async () => true, open: f.open });
  expect(out).toEqual({ summary: '{"summary":true}', complete: '{"whole":true}' });
  expect(f.state.ran[0].command).toEqual(["rea", "analyze", "/work/docker", "--json", "--detail", "summary", "--evidence_output", "/work/out/evidence.json"]);
  expect(f.state.read).toEqual(["out/evidence.json"]);
  expect(readdirSync("docker").includes("chrome.Dockerfile")).toBe(true);
});

it("refuses to read anything before its image is here, and says what it could not do", async () => {
  const f = fakeRea(() => ({ code: 0, output: "{}" }));
  await expect(rea("packages/runner/rea.ts", home(), { image: "xenon/rea:test", look: async () => false, open: f.open })).rejects.toThrow(
    "The image xenon/rea:test is not on this machine. Run: xenon runner belt --get",
  );
  await expect(rea("packages/runner/nowhere.ts", home(), { look: async () => true, open: f.open })).rejects.toThrow("There is nothing at packages/runner/nowhere.ts.");
  expect(f.state.opened).toBe(0);
  const on = { image: "xenon/rea:test", look: async () => true };
  await expect(rea("packages/runner/rea.ts", home(), { ...on, open: fakeRea(() => ({ code: 1, output: "nope" })).open })).rejects.toThrow("REA could not read it (exit 1): nope");
  await expect(rea("packages/runner/rea.ts", home(), { ...on, open: fakeRea(() => ({ code: 137, output: "", stopped: "memory" })).open })).rejects.toThrow("REA ran out of memory: 4 GB was not enough for this program.");
  await expect(rea("packages/runner/rea.ts", home(), { ...on, open: fakeRea(() => ({ code: 143, output: "", stopped: "time" })).open })).rejects.toThrow("REA did not finish in half an hour. A smaller program, or one at a time.");
});

it.skipIf(problem || !(await here("xenon/rea:7.2.0")))("reads a real application with REA, and its whole analysis shows what the application hides", async () => {
  const app = mkdtempSync(join(tmpdir(), "xenon-rea-app-"));
  tops.push(app);
  writeFileSync(join(app, "package.json"), '{"name":"app","version":"1.0.0","main":"main.js"}');
  writeFileSync(join(app, "main.js"), 'const key = "sk-live-abcdef0123456789";\nexport const token = (u) => fetch("https://api.example.net/v1/" + u, { headers: { authorization: "Bearer " + key } });\n');
  const out = await rea(app, home());
  expect(JSON.parse(out.summary).summary.subject.name).toBe(basename(app));
  // The endpoint and the key the application carries are in its whole analysis, not in the summary.
  expect(out.complete).toContain("api.example.net");
  expect(out.complete).toContain("sk-live-abcdef0123456789");
  expect(out.summary).not.toContain("sk-live-abcdef0123456789");
}, 10 * 60000);
