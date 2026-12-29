import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { belt, exposed, images, offered, place, softwareTag, standing, type Ask, type Name } from "../packages/runner/belt.ts";
import { charter, type Charter } from "../packages/runner/charter.ts";
import { keep, place as keptAt } from "../packages/runner/stash.ts";
import { leaks, places, telling } from "../packages/runner/words.ts";
import type { Network, Sandbox } from "../packages/runner/sandbox.ts";

const made = (extra: object = {}): Charter =>
  charter.parse({
    version: 1, name: "Shop spring",
    targets: [{ kind: "host", host: "shop.example.com" }, { kind: "cidr", cidr: "8.8.8.0/24" }],
    intensity: "standard", rps: 10, minutes: 60, excludedPaths: ["/admin"],
    authorization: { basis: "authorized", holder: "Acme Ltd", reference: "Contract 42", until: "2999-01-01" },
    engine: "xenon", report: "import", ...extra,
  });
/** A sandbox that only remembers what it was told, and answers as asked: the same for everything, or by what ran. */
const fake = () => {
  const writes: [string, string][] = [], runs: string[][] = [];
  let answer: { code: number; output: string } | ((c: { command: string[] }) => { code: number; output: string }) = { code: 1, output: "" };
  const box = {
    write: async (path: string, content: string | Buffer) => void writes.push([path, String(content)]),
    run: async (c: { command: string[] }) => (runs.push(c.command), typeof answer === "function" ? answer(c) : answer),
  } as unknown as Sandbox;
  return {
    writes, runs,
    answer: (code: number, output: string) => (answer = { code, output }),
    reply: (by: (c: { command: string[] }) => { code: number; output: string }) => (answer = by),
    ask: (c: Charter, id = "1", left = 600000): Ask => ({ box, net: { proxy: "http://172.18.0.1:3128" } as Network, charter: c, home: "/nowhere", id, left }),
  };
};
const all: Name[] = ["port_scan", "http_probe", "crawl", "vuln_scan", "fuzz", "xss_check", "sqli_check"];
const built = async (name: Name, args: unknown, c: Charter = made(), left?: number) => {
  const f = fake();
  const parsed = belt[name].input.parse(args);
  const command = await belt[name].build(parsed, f.ask(c, "7", left));
  return { command, ...f, parsed };
};
/** Options no engagement may ever hand a tool. */
const forbidden = /(^|\s)(--os-shell|--os-cmd|--sql-shell|--sql-query|--file-write|--file-dest|--priv-esc|--reg-add|--eval|--tamper|--crawl|--data|--forms|--dump|-shell|--blind-oob|--sxss|-recursion|--deep-scan|--custom-payload)(\s|$)/;
const parts = (argv: string[]) => argv.join("\n");

it("points a tool only where the charter lets it", () => {
  const c = made();
  expect(place(c, "https://shop.example.com/a?b=1#x").pathname).toBe("/a");
  expect(place(c, "shop.example.com:8443/x").port).toBe("8443");
  expect(place(c, "http://8.8.8.9/").hostname).toBe("8.8.8.9");
  const refused = (given: string, why: string) => expect(() => place(c, given), given).toThrow(why);
  refused("https://other.example.net/", "not among the targets");
  refused("https://evilshop.example.com/", "not among the targets");
  refused("https://shop.example.com:8444/", "not open at the intensity");
  refused("https://shop.example.com/admin/users", "excluded");
  refused("https://shop.example.com/%61dmin", "excluded");
  refused("https://user:pw@shop.example.com/", "without a password");
  refused("198.51.100.1", "not among the targets");
  refused("ftp://shop.example.com/", "not among the targets");
  refused("not an address at all", "not an address");
  expect(() => place(made({ intensity: "passive" }), "shop.example.com:22"), "passive").toThrow("not open at the intensity");
});

it("flags a public file by its kind, and not a page that answers anything", () => {
  const at = "http://shop.example.com";
  expect(exposed(at + "/.git/config", 200, "text/plain")?.level).toBe("error");
  expect(exposed(at + "/.env", 200, "text/plain")?.ruleId).toBe("exposed-env-file");
  expect(exposed(at + "/backup.sql", 200, "application/sql")?.level).toBe("error");
  expect(exposed(at + "/server-status", 200, "text/plain")?.ruleId).toBe("exposed-status-page");
  expect(exposed(at + "/package.json", 200, "application/json")?.level).toBe("note");
  // A single-page application answers every path with its page: that is no leak.
  expect(exposed(at + "/.env", 200, "text/html; charset=utf-8")).toBeUndefined();
  expect(exposed(at + "/.git/config", 404, "text/plain")).toBeUndefined();
  expect(exposed(at + "/docs", 200, "text/html")).toBeUndefined();
  expect(exposed(at + "/login", 200, "text/html")).toBeUndefined();
  // Every telling has an id of its own, so two of them never share a rule.
  expect(new Set(telling.map((t) => t.id)).size).toBe(telling.length);
  for (const list of [places, leaks]) expect(new Set(list).size, "duplicates in a word list").toBe(list.length);
});

it("offers a model only what the runner has, at the intensity that was signed", () => {
  expect(offered(made({ intensity: "passive" }), all).map((t) => t.name)).toEqual(["port_scan", "http_probe", "crawl"]);
  expect(offered(made(), all).map((t) => t.name)).toEqual(["port_scan", "http_probe", "crawl", "vuln_scan"]);
  expect(offered(made({ intensity: "intrusive" }), all).map((t) => t.name)).toEqual(all);
  expect(offered(made({ intensity: "intrusive" }), ["port_scan", "sqli_check"]).map((t) => t.name)).toEqual(["port_scan", "sqli_check"]);
  expect(offered(made(), [])).toEqual([]);
  // Every tool is one the policy lets the pentest agent call.
  for (const n of all) {
    expect(belt[n].say.name).toBe(n);
    expect(["passive", "standard", "intrusive"]).toContain(belt[n].least);
  }
});

it("reports what each tool still needs", async () => {
  const home = mkdtempSync(join(tmpdir(), "xenon-belt-"));
  try {
    const here = async (image: string) => image === images.httpx;
    const rows = await standing(home, here);
    expect(rows.find((r) => r.name === "http_probe")?.needs).toEqual([]);
    expect(rows.find((r) => r.name === "crawl")?.needs).toEqual([images.katana]);
    expect(rows.find((r) => r.name === "vuln_scan")?.needs).toEqual(["templates", images.nuclei]);
    expect(rows.find((r) => r.name === "sqli_check")?.needs).toEqual(["sqlmap", images.python]);
    expect(rows.find((r) => r.name === "port_scan")?.needs).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("keeps a file only when it is what its hash says, and then never asks for it again", async () => {
  const home = mkdtempSync(join(tmpdir(), "xenon-belt-"));
  const good = Buffer.from("a tool, as its maker published it"), sha = createHash("sha256").update(good).digest("hex");
  const get = vi.fn(async () => new Response(Buffer.from("something else entirely")));
  try {
    await expect(keep("ffuf", home, get as typeof fetch, sha)).rejects.toThrow("is not what was expected. Nothing was kept.");
    expect(readdirSync(home)).toEqual([]);
    get.mockImplementation(async () => new Response(good));
    expect(await keep("ffuf", home, get as typeof fetch, sha)).toEqual(good);
    expect(statSync(keptAt("ffuf", home)).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "belt")).mode & 0o777).toBe(0o700);
    await keep("ffuf", home, get as typeof fetch, sha);
    expect(get).toHaveBeenCalledTimes(2);
    // A changed file is not used, and is replaced only by a good one.
    writeFileSync(keptAt("ffuf", home), "changed behind our back");
    get.mockImplementation(async () => new Response(Buffer.from("changed too")));
    await expect(keep("ffuf", home, get as typeof fetch, sha)).rejects.toThrow("Nothing was kept");
    expect(existsSync(keptAt("ffuf", home) + ".left")).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("builds a port scan that goes through the proxy, and cuts a range to what the time allows", async () => {
  const c = made();
  const web = await built("port_scan", { targets: ["shop.example.com"], ports: "web" }, c);
  expect(web.command.command?.slice(0, 3)).toEqual(["node", "-e", expect.any(String)]);
  expect(web.command.command?.at(-3)).toBe("http://172.18.0.1:3128");
  expect(JSON.parse(web.writes[0][1])).toEqual({ targets: ["shop.example.com"], ports: [80, 443, 3000, 5000, 8000, 8008, 8080, 8081, 8443, 8888] });
  // Ten ports at ten a second: a second, where every port is two minutes.
  const allPorts = await built("port_scan", { targets: ["shop.example.com"] }, c);
  expect(JSON.parse(allPorts.writes[0][1]).ports).toHaveLength(1032);
  // 256 addresses times 1034 ports is 27 minutes at ten a second, and more than the engagement has left.
  const range = await built("port_scan", { targets: ["8.8.8.0/24"] }, c, 10 * 60000);
  const cut = JSON.parse(range.writes[0][1]);
  expect(cut.targets).toHaveLength(256);
  expect(cut.targets[255]).toBe("8.8.8.255");
  expect(cut.ports).toHaveLength(10);
  await expect(built("port_scan", { targets: ["8.8.8.0/24"] }, c, 60000)).rejects.toThrow("too many to scan in the time left");
  await expect(built("port_scan", { targets: ["198.51.100.0/24"] }, c)).rejects.toThrow("not among the targets");
  await expect(built("port_scan", { targets: ["other.example.com"] }, c)).rejects.toThrow("not among the targets");
  await expect(built("port_scan", { targets: ["-oX", "everything"] }, c)).rejects.toThrow();
});

it("reads a port scan as the proxy answered it", () => {
  const out = [
    { host: "shop.example.com", port: 8081, state: "open", ms: 8 },
    { host: "8.8.8.9", port: 6379, state: "open", ms: 9 },
    { host: "8.8.8.9", port: 22, state: "no answer", ms: 8001 },
    { host: "8.8.8.9", port: 25, state: "refused", ms: 3 },
    { done: 1034, open: 2, unanswered: 1, refused: 1 },
  ].map((r) => JSON.stringify(r)).join("\n");
  const { found, said } = belt.port_scan.read(out, "", fake().ask(made()), {});
  expect(said).toMatchObject({ scanned: 1034, noAnswer: 1, refusedByScope: 1 });
  expect((said as { hosts: { host: string; ports: string[] }[] }).hosts).toEqual([
    { host: "shop.example.com", ports: ["8081 (HTTP)"] },
    { host: "8.8.8.9", ports: ["6379 (Redis)"] },
  ]);
  expect(found).toEqual([
    { ruleId: "port-open-6379", level: "warning", message: { text: expect.stringContaining("Redis answers on 8.8.8.9") }, locations: [expect.objectContaining({ physicalLocation: expect.objectContaining({ artifactLocation: { uri: "tcp://8.8.8.9:6379" } }) })] },
  ]);
  // Stopped before the end: said so, and what was found by then is still there.
  expect(belt.port_scan.read(out.split("\n")[0], "", fake().ask(made()), {}).said).toMatchObject({ stopped: expect.stringContaining("stopped"), hosts: [{ host: "shop.example.com" }] });
});

it("builds a probe of the addresses given, on the ports the intensity opens", async () => {
  const c = made();
  const { command, writes } = await built("http_probe", { urls: ["shop.example.com", "https://shop.example.com:8443/a?b=1", "8.8.8.9"] }, c);
  expect(command.image).toBe(images.httpx);
  expect(writes[0][1].trim().split("\n")).toEqual(["http://shop.example.com/", "https://shop.example.com/", "https://shop.example.com:8443/", "http://8.8.8.9/", "https://8.8.8.9/"]);
  const argv = parts(command.command!);
  expect(argv).toContain("-l\nin/7.txt");
  for (const flag of ["-json", "-irh", "-silent", "-nfs", "-duc", "-no-stdin"]) expect(argv).toContain("\n" + flag + "\n");
  expect(argv).toContain("\n-rl\n10\n");
  expect(argv).toContain("User-Agent: xenon-engagement/Shop spring");
  expect(argv).not.toMatch(forbidden);
  await expect(built("http_probe", { urls: ["https://other.example.net/"] }, c)).rejects.toThrow("not among the targets");
  await expect(built("http_probe", { urls: ["shop.example.com:8444"] }, c)).rejects.toThrow("not open at the intensity");
  await expect(built("http_probe", { urls: [] }, c)).rejects.toThrow();
});

it("reads a probe's answers into header findings without keeping a cookie's value", () => {
  const out = [
    { url: "https://shop.example.com/", status_code: 200, title: "Shop", webserver: "nginx/1.18.0", tech: ["Nginx", "PHP"], cdn_name: "", header: { server: "nginx/1.18.0", set_cookie: "sid=abc123; Path=/, cart=xyz; Secure; HttpOnly", x_powered_by: "PHP/7.4" } },
    { url: "http://shop.example.com/", status_code: 200, status: "200", header: { server: "nginx/1.18.0", strict_transport_security: "max-age=31536000", x_frame_options: "SAMEORIGIN", x_content_type_options: "nosniff", set_cookie: "sid=abc123; Path=/" } },
    { url: "https://shop.example.com:8443/", failed: true, status_code: 0, header: {} },
  ].map((r) => JSON.stringify(r)).join("\n");
  const { found, said } = belt.http_probe.read(out, "", fake().ask(made()), { urls: [] });
  // The HTTPS address: five of its own. The HTTP one next to it: a version and a cookie flag.
  const rules = found.map((f) => f.ruleId + " " + f.level + " " + f.locations[0].physicalLocation.artifactLocation.uri).sort();
  expect(rules).toEqual([
    "http-cookie-no-httponly note http://shop.example.com/", "http-cookie-no-httponly note https://shop.example.com/", "http-cookie-no-secure warning https://shop.example.com/",
    "http-framing-open warning https://shop.example.com/", "http-no-hsts warning https://shop.example.com/", "http-no-nosniff note https://shop.example.com/",
    "http-server-version note http://shop.example.com/", "http-server-version note https://shop.example.com/",
  ]);
  expect(found.every((f) => !/abc123|cart=xyz/.test(f.message.text))).toBe(true);
  expect(found.every((f) => /^https?:\/\/shop\.example\.com\/$/.test(f.locations[0].physicalLocation.artifactLocation.uri))).toBe(true);
  expect(found.find((f) => f.ruleId === "http-no-hsts")?.locations[0].physicalLocation.artifactLocation.uri).toBe("https://shop.example.com/");
  const answers = (said as { answers: { url: string; status: number; headers: Record<string, string>; failed?: boolean }[] }).answers;
  expect(answers[0]).toMatchObject({ url: "https://shop.example.com/", status: 200, headers: { server: "nginx/1.18.0", "x-powered-by": "PHP/7.4" } });
  expect(answers[1].headers["strict-transport-security"]).toBe("max-age=31536000");
  expect(answers[2].failed).toBe(true);
  expect(JSON.stringify(said)).not.toContain("abc123");
});

it("builds a crawl that stays on one host and never fills in a form", async () => {
  const c = made();
  const { command } = await built("crawl", { url: "https://shop.example.com/a?b=1#frag" }, c);
  expect(command.image).toBe(images.katana);
  const argv = parts(command.command!);
  expect(argv).toContain("-u\nhttps://shop.example.com/a?b=1");
  for (const flag of ["-jsonl", "-or", "-fs\nfqdn", "-kf\nall", "-proxy\nhttp://172.18.0.1:3128", "-mdp\n150", "-mrs\n200000"]) expect(argv).toContain("\n" + flag + "\n");
  expect(argv).toContain("-cos\n^https?://[^/]+/admin([/?#].*)?$");
  expect(argv).not.toMatch(forbidden);
  await expect(built("crawl", { url: "https://shop.example.com/admin" }, c)).rejects.toThrow("excluded");
  await expect(built("crawl", { url: "https://shop.example.com/", depth: 9 }, c)).rejects.toThrow();
});

it("reads a crawl: its pages and forms for the model, its bodies for nobody", () => {
  const row = (endpoint: string, status: number, type: string, body = "", tag?: string) =>
    JSON.stringify({ timestamp: "2026-12-24T12:00:00Z", request: { method: "GET", endpoint, ...(tag ? { tag } : {}) }, response: { status_code: status, headers: { "Content-Type": type }, content_length: body.length, body } });
  const out = [
    row("http://shop.example.com/", 200, "text/html; charset=utf-8", '<form action="/search" method="get"><input name="q"><select name="sort"></select></form><form method="post" action="/login"><input type="password" name="pass"></form><a href="/item?id=1">x</a>'),
    row("http://shop.example.com/.git/config", 200, "text/plain", "[core]\n\tbare = false"),
    row("http://shop.example.com/.env", 200, "text/html; charset=utf-8", "<html>the app's page</html>"),
    row("http://shop.example.com/item?id=1", 200, "text/html; charset=utf-8", "<html>apple</html>", "a"),
    row("http://shop.example.com/static/a.css", 200, "text/css", "body{}"),
    row("http://shop.example.com/login", 401, "text/html", "<html>login</html>"),
    "not json at all",
  ].join("\n");
  const { found, said, kept } = belt.crawl.read(out, "", fake().ask(made()), { url: "" });
  expect(found.map((f) => f.ruleId)).toEqual(["exposed-git-folder"]);
  expect(said).toMatchObject({
    parameters: [{ path: "/item", names: ["id"] }],
    forms: [{ page: "http://shop.example.com/", action: "/search", method: "GET", fields: ["q", "sort"] }, { page: "http://shop.example.com/", action: "/login", method: "POST", fields: ["pass"] }],
    flagged: [expect.stringContaining("Git folder")],
  });
  expect((said as { pages: { url: string; status: number }[] }).pages.map((p) => p.url)).toEqual([
    "http://shop.example.com/", "http://shop.example.com/.git/config", "http://shop.example.com/.env", "http://shop.example.com/item?id=1", "http://shop.example.com/login",
  ]);
  expect(kept).not.toContain("the app's page");
  expect(kept).not.toContain("apple");
  expect(kept).toContain(".git/config");
  expect(kept).not.toContain("not json at all");
});

const stash = keptAt("templates", join(homedir(), ".xenon"));
it.skipIf(!existsSync(stash))("leaves out, in every pass, each template upstream's own list keeps out", async () => {
  // The list as it ships with the templates this machine keeps; on a machine without them there is nothing to compare.
  const list = execFileSync("tar", ["-xzOf", stash, "nuclei-templates-10.5.4/.nuclei-ignore"], { encoding: "utf8" });
  const files = list.split("\n").filter((l) => /^\s*- http\//.test(l)).map((l) => l.trim().slice(2 + "http/".length));
  expect(files.length).toBeGreaterThan(5);
  for (const pass of ["exposures", "misconfiguration", "panels", "takeovers", "software", "all"] as const) {
    const { writes } = await built("vuln_scan", { target: "shop.example.com", pass, software: ["php"] }, made({ intensity: "intrusive", excludedPaths: [] }));
    const skip = writes[0][1].split("\n");
    for (const file of files) {
      // Named one by one, or inside a folder the pass never opens.
      const at = "/work/belt/templates/http/" + file;
      expect(skip.some((s) => s === at || s === at.split("/").slice(0, 6).join("/")), pass + " " + file).toBe(true);
    }
  }
});

it("builds a scan by template that leaves out whatever floods, guesses or changes the target", async () => {
  const f = fake();
  f.answer(0, "/work/belt/templates/http/exposures/files/asks-for-admin.yaml\n/work/belt/templates/http/cves/2020/asks-for-admin.yaml\n");
  const parsed = belt.vuln_scan.input.parse({ target: "https://shop.example.com/a", pass: "exposures", severities: ["high", "critical"] });
  const command = await belt.vuln_scan.build(parsed, f.ask(made(), "3"));
  const argv = parts(command.command!);
  expect(command.image).toBe(images.nuclei);
  // Upstream's list of weak templates is read from a configuration directory of the scanner's own: it is told where that is.
  expect(command.env).toEqual({ NUCLEI_CONFIG_DIR: "/work/belt/templates" });
  expect(argv).toContain("-u\nhttps://shop.example.com/");
  expect(argv).toContain("-t\n/work/belt/templates/http/exposures,/work/belt/templates/http/vulnerabilities/generic");
  expect(argv).toContain("-s\nhigh,critical");
  const tags = argv.split("\n-etags\n")[1].split("\n")[0].split(",");
  for (const tag of ["dos", "flood", "intrusive", "default-login", "oast", "token-spray", "credential-stuffing", "file-upload", "time-based-sqli"]) expect(tags, tag).toContain(tag);
  expect(f.runs[0]).toEqual(["grep", "-rlF", "-e", "/admin", "--", "/work/belt/templates/http"]);
  // At standard a template that writes is left out as well.
  expect(f.runs[1][2]).toContain("unsafe: true");
  const skip = f.writes[0][1].split("\n").filter(Boolean);
  expect(skip).toContain("/work/belt/templates/http/exposures/files/asks-for-admin.yaml");
  expect(skip).toContain("/work/belt/templates/http/default-logins");
  expect(skip).toContain("/work/belt/templates/http/fuzzing");
  expect(skip).toContain("/work/belt/templates/http/cves/2019/CVE-2019-14696.yaml");
  expect(skip).toContain("/work/belt/templates/http/exposed-panels");
  expect(skip).not.toContain("");
  expect(argv).not.toMatch(forbidden);
  expect(argv).not.toContain("-headless");
  // At intrusive the payloads that may run on the target are allowed in; flooding and guessing never are.
  const deep = await built("vuln_scan", { target: "shop.example.com", pass: "panels" }, made({ intensity: "intrusive" }));
  const deepTags = parts(deep.command.command!).split("\n-etags\n")[1].split("\n")[0].split(",");
  expect(deepTags).not.toContain("intrusive");
  expect(deepTags).toContain("dos");
  expect(parts(deep.command.command!)).toContain("-t\n/work/belt/templates/http/exposed-panels,/work/belt/templates/http/default-logins");
  // At intrusive nothing is unsafe any more, but what would crash the target or change what it keeps is still looked for.
  expect(deep.runs.map((r) => r.slice(1, 2))).toEqual([["-rlF"], ["-rlEi"], ["-rlE"], ["-rlE"]]);
  expect(f.runs.map((r) => r[1])).toEqual(["-rlF", "-rlE", "-rlEi", "-rlE", "-rlE"]);
  // The software pass is picked by the names the probe reported, written as the scanner's tags are, and nothing else.
  const soft = await built("vuln_scan", { target: "shop.example.com", pass: "software", software: ["WordPress", "PHP 8", "PHP:7.4.3", "Apache HTTP Server"] });
  const softArgv = parts(soft.command.command!);
  expect(softArgv).toContain("-tags\nwordpress,php-8,php,apache-http-server");
  // The probe reports "PHP:7.4.3": the version after the colon is not part of the name.
  expect([softwareTag("PHP:7.4.3"), softwareTag(" Apache HTTP Server "), softwareTag("Next.js 14"), softwareTag(":"), softwareTag("C++ Runtime")]).toEqual([
    "php", "apache-http-server", "next.js-14", "", "c-runtime",
  ]);
  expect(softArgv).toContain("-t\n/work/belt/templates/http/cves,/work/belt/templates/http/vulnerabilities,/work/belt/templates/http/technologies,/work/belt/templates/http/miscellaneous");
  await expect(built("vuln_scan", { target: "shop.example.com", pass: "software" }, made())).rejects.toThrow("needs the names the probe reported");
  // A name is written as the scanner's tags are before it is used, so nothing else can ride in on it; one that leaves nothing is refused.
  const odd = await built("vuln_scan", { target: "shop.example.com", pass: "software", software: ["A b;rm -rf"] }, made());
  expect(parts(odd.command.command!)).toContain("-tags\na-b-rm-rf");
  await expect(built("vuln_scan", { target: "shop.example.com", pass: "software", software: [":"] }, made())).rejects.toThrow();
  await expect(built("vuln_scan", { target: "other.example.net", pass: "exposures" }, made())).rejects.toThrow("not among the targets");
});

it("reads a port scan that was cut short as one, saying how far it got", () => {
  const line = (o: object) => JSON.stringify(o) + "\n";
  const ask = () => fake().ask(made());
  const args = belt.port_scan.input.parse({ targets: ["shop.example.com"], ports: "all" });
  const cut = belt.port_scan.read(line({ host: "shop.example.com", port: 22, state: "no answer" }) + line({ done: 40, total: 10000, open: 0, unanswered: 39, refused: 1, trouble: "connect ENOENT" }), "", ask(), args);
  expect(cut.said).toMatchObject({ scanned: 40, noAnswer: 39, refusedByScope: 1, stopped: "It was stopped before every port was asked: 40 of 10000. connect ENOENT." });
  const whole = belt.port_scan.read(line({ host: "shop.example.com", port: 443, state: "open" }) + line({ done: 10000, total: 10000, open: 1, unanswered: 9999, refused: 0 }), "", ask(), args);
  expect(whole.said).toMatchObject({ scanned: 10000, noAnswer: 9999 });
  expect((whole.said as { stopped?: string }).stopped).toBeUndefined();
  // Before it said how far it got, a scan with no last line was one that was cut off.
  const none = belt.port_scan.read(line({ host: "shop.example.com", port: 443, state: "open" }), "", ask(), args);
  expect((none.said as { stopped?: string }).stopped).toMatch(/^It was stopped before every port was asked: 0 of its\./);
});

it("leaves out every template that says it crashes or exhausts the target, at any intensity, but not one that only reads a version", async () => {
  const root = "/work/belt/templates/http";
  const f = fake();
  f.reply((c) => {
    const list =
      c.command[1] === "-rlEi"
        ? [root + "/cves/2026/CVE-2026-109618.yaml", root + "/cves/2024/CVE-2024-20353.yaml"]
        : c.command[1] === "-rlE" && /passive/.test(c.command[2])
          ? [root + "/cves/2024/CVE-2024-20353.yaml"]
          : c.command[1] === "-rlE" && /PUT/.test(c.command[2])
            ? [root + "/miscellaneous/puts-a-file.yaml"]
            : [];
    return list.length ? { code: 0, output: list.join("\n") + "\n" } : { code: 1, output: "" };
  });
  for (const intensity of ["standard", "intrusive"] as const) {
    f.runs.length = 0;
    f.writes.length = 0;
    const args = belt.vuln_scan.input.parse({ target: "shop.example.com", pass: "software", software: ["php"] });
    await belt.vuln_scan.build(args, f.ask(made({ intensity }), "5"));
    const skip = f.writes.at(-1)![1].split("\n").filter(Boolean);
    // "Active Crash Detection", with bodies of megabytes meant to kill a worker: never, whatever was signed.
    expect(skip, intensity).toContain(root + "/cves/2026/CVE-2026-109618.yaml");
    expect(skip, intensity).toContain(root + "/miscellaneous/puts-a-file.yaml");
    // A template that reads a version to report a known weakness sends nothing that harms.
    expect(skip, intensity).not.toContain(root + "/cves/2024/CVE-2024-20353.yaml");
    expect(f.runs.map((r) => r[1])).toEqual(intensity === "standard" ? ["-rlF", "-rlE", "-rlEi", "-rlE", "-rlE"] : ["-rlF", "-rlEi", "-rlE", "-rlE"]);
  }
});

it("reads a template scan, with its evidence and no cookie", () => {
  const out = [
    JSON.stringify({
      "template-id": "git-config", "template-path": "/work/belt/templates/http/exposures/configs/git-config.yaml",
      info: { name: "Git Configuration - Detect", severity: "medium", tags: ["config", "git", "exposure"], classification: { "cve-id": null, "cwe-id": ["cwe-200"] } },
      "matched-at": "http://shop.example.com/.git/config", request: "GET /.git/config", response: "HTTP/1.1 200 OK\r\nSet-Cookie: ***\r\n[core]",
      "extracted-results": ["url = https://user:pass@git.example.com/x.git"],
 "curl-command": "curl 'http://shop.example.com/.git/config'", "matcher-status": true,
    }),
    JSON.stringify({
      "template-id": "CVE-2021-44228", "template-path": "/work/belt/templates/http/cves/2021/CVE-2021-44228.yaml",
      info: { name: "Log4j RCE", severity: "critical", tags: ["cve", "rce"], classification: { "cve-id": ["CVE-2021-44228"] }, remediation: "Update log4j." },
      "matched-at": "http://shop.example.com/api?x=${jndi:ldap://oast/}", host: "shop.example.com",
    }),
    JSON.stringify({ "template-id": "tech-detect", info: { name: "Tech Detect", severity: "info" }, "matched-at": "http://shop.example.com/" }),
    JSON.stringify({ "template-id": "some-panel", "template-path": "/work/belt/templates/http/technologies/some-panel.yaml", info: { name: "Panel", severity: "info" }, "matched-at": "http://shop.example.com/panel" }),
    JSON.stringify({ duration: "0:00:47", errors: "0", hosts: "1", matched: "2", requests: "2350", templates: "734" }),
  ].join("\n");
  const { found, said } = belt.vuln_scan.read(out, "", fake().ask(made()), { target: "" });
  expect(found.map((f) => [f.ruleId, f.level, f.locations[0].physicalLocation.artifactLocation.uri])).toEqual([
    ["nuclei-git-config", "warning", "http://shop.example.com/.git/config"],
    ["nuclei-CVE-2021-44228", "error", "http://shop.example.com/api"],
  ]);
  expect(found[0].message.text).toContain("Evidence: url = https://user:pass@git.example.com/x.git");
  expect(found[0].message.text).toContain("(CWE-200)");
  expect(found[1].message.text).toContain("Fix: Update log4j.");
  expect((said as { total: number }).total).toBe(2);
  // What the scanner says of itself comes last: how much it asked, and how much of that failed.
  const health = (errors: number, requests: number) =>
    belt.vuln_scan.read(out.replace(/\n$/, "") + "\n" + JSON.stringify({ duration: "0:00:40", errors: String(errors), requests: String(requests), percent: "100" }) + "\n", "", fake().ask(made()), { target: "" }).said as {
      asked: number;
      failed: number;
      blind?: string;
    };
  expect(health(3, 300)).toMatchObject({ asked: 300, failed: 3 });
  expect(health(3, 300).blind).toBeUndefined();
  // A pass whose requests mostly failed checked little: that is said, so it never reads as a clean result.
  expect(health(229, 318)).toMatchObject({ asked: 318, failed: 229, blind: expect.stringContaining("More than half of its 318 requests failed (229)") });
});

it("builds a fuzz from a list Xenon wrote, without an excluded path in it", async () => {
  const { command, writes } = await built("fuzz", { url: "https://shop.example.com/x", list: "places" }, made({ intensity: "intrusive" }));
  expect(command.image).toBeUndefined();
  const argv = parts(command.command!);
  expect(argv.startsWith("/work/belt/ffuf/ffuf\n-u\nhttps://shop.example.com/x/FUZZ\n-w\nin/7.txt\n-json\n")).toBe(true);
  for (const flag of ["-noninteractive", "-ac", "-ic", "-mc\n200,204,301,302,307,308,401,403,405", "-rate\n10", "-maxtime"]) expect(argv).toContain("\n" + flag + "\n");
  expect(argv).not.toMatch(forbidden);
  const words = writes[0][1].split("\n").filter(Boolean);
  expect(words).toContain("login");
  // The excluded path is /admin, and this fuzz is pointed under /x: nothing here lands on it.
  expect(words).toContain("admin");
  expect(words.at(-1)).toBe("analytics");
  // Pointed at the root, a name that would land on the excluded path is left out, with what begins the same way.
  const root = await built("fuzz", { url: "https://shop.example.com", list: "places" }, made({ intensity: "intrusive" }));
  const atRoot = root.writes[0][1].split("\n");
  expect(atRoot).not.toContain("admin");
  expect(atRoot).toContain("login");
  // An excluded path is never asked for, nor anything under it; a name that merely begins the same way still is.
  const leaky = await built("fuzz", { url: "https://shop.example.com/", list: "leaks" }, made({ intensity: "intrusive", excludedPaths: ["/backup.sql", "/.git", "/.env"] }));
  const leakWords = leaky.writes[0][1].split("\n");
  expect(leakWords).not.toContain("backup.sql");
  expect(leakWords).not.toContain(".git/config");
  expect(leakWords).not.toContain(".env");
  expect(leakWords).toContain(".env.bak");
  expect(leakWords).toContain("id_rsa");
  expect(leaky.writes[0][1]).toContain(".env");
  await expect(built("fuzz", { url: "https://shop.example.com/admin/" }, made({ intensity: "intrusive" }))).rejects.toThrow("excluded");
  await expect(built("fuzz", { url: "https://shop.example.com/", list: "everything" }, made({ intensity: "intrusive" }))).rejects.toThrow();
});

it("reads a fuzz as the addresses that answered", () => {
  const out = [
    { input: { FUZZ: "LmVudg==" }, position: 1, status: 200, length: 227, "content-type": "text/plain", url: "http://shop.example.com/.env" },
    { input: { FUZZ: "bG9naW4=" }, position: 2, status: 200, length: 413, "content-type": "text/html; charset=utf-8", url: "http://shop.example.com/login" },
    // A line that is not whole, as when a run is cut off, is skipped.
    '{ "input": { "FUZZ": "x", "status": 500 }',
    { input: { FUZZ: "YWRtaW4=" }, status: 401, length: 16, "content-type": "text/plain", url: "http://shop.example.com/admin" },
  ].map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n");
  const { found, said } = belt.fuzz.read(out, "", fake().ask(made({ intensity: "intrusive" }), "2"), { url: "", list: "places" });
  expect(found.map((f) => f.ruleId)).toEqual(["exposed-env-file"]);
  expect(said).toMatchObject({ total: 3, flagged: [expect.stringContaining("environment file")] });
  expect((said as { answered: { url: string }[] }).answered.map((a) => a.url)).toEqual(["http://shop.example.com/.env", "http://shop.example.com/login", "http://shop.example.com/admin"]);
});

it("builds an XSS check that stays at detection and a SQL check that cannot exploit", async () => {
  const deep = made({ intensity: "intrusive" });
  const xss = await built("xss_check", { url: "https://shop.example.com/search?q=word" }, deep);
  expect(xss.command.image).toBe(images.dalfox);
  const x = parts(xss.command.command!);
  expect(x).toContain("/app/dalfox\nscan\nhttps://shop.example.com/search?q=word\n--format\nsarif");
  for (const flag of ["--waf-bypass\noff", "--proxy\nhttp://172.18.0.1:3128", "--rate-limit\n10", "--max-payloads-per-param\n120", "--user-agent\nxenon-engagement/Shop spring"]) expect(x).toContain(flag);
  expect(x).not.toMatch(forbidden);
  expect(x).not.toContain("--remote");
  expect(x).not.toContain("--config");
  expect(belt.xss_check.take?.({ url: "" }, xss.command && (fake().ask(deep, "7")))).toEqual(["cat", "out/7.sarif"]);
  const sql = await built("sqli_check", { url: "https://shop.example.com/item?id=1", parameter: "id" }, deep);
  expect(sql.command.image).toBe(images.python);
  const q = parts(sql.command.command!);
  expect(q.startsWith("python\n/work/belt/sqlmap/sqlmap.py\n-u\nhttps://shop.example.com/item?id=1\n")).toBe(true);
  for (const flag of ["--batch", "--flush-session", "--level\n1", "--risk\n1", "--technique\nBE", "--answers\nexploit=N,include all tests=N,use those=Y", "--proxy\nhttp://172.18.0.1:3128", "--threads\n1", "-p\nid"]) expect(q).toContain(flag);
  expect(q).not.toMatch(forbidden);
  expect(q).not.toMatch(/--[a-z-]*shell|--(dump|banner|users|passwords|tables|columns|all)\b/);
  expect(belt.sqli_check.take?.({ url: "" }, fake().ask(deep, "7"))).toEqual(["sh", "-c", "cat out/7/*/log"]);
  await expect(built("sqli_check", { url: "https://shop.example.com/item" }, deep)).rejects.toThrow("with a parameter");
  await expect(built("sqli_check", { url: "https://shop.example.com/item?id=1", parameter: "id;rm -rf" }, deep)).rejects.toThrow();
});

it("reads what the XSS and SQL tools found", () => {
  const sarif = JSON.stringify({
    version: "2.1.0",
    runs: [{
      tool: { driver: { name: "Dalfox" } },
      results: [
        { ruleId: "dalfox/cwe-79", level: "error", message: { text: "Triggered XSS Payload (DOM marker): q=<svg onload=alert(1) class=dlx1>. Evidence: DOM verification successful for param q" }, locations: [{ physicalLocation: { artifactLocation: { uri: "http://shop.example.com/search?q=%3Csvg%20onload%3Dalert%281%29%20class%3Ddlx1%3E" } } }], properties: { type: "V", param: "q", payload: "<svg onload=alert(1) class=dlx1>" } },
        { ruleId: "dalfox/cwe-79", level: "note", message: { text: "[R] Triggered XSS Payload (reflected): id=\" onerror=alert(1)" }, locations: [{ physicalLocation: { artifactLocation: { uri: "http://shop.example.com/item?id=x" } } }], properties: { type: "R", param: "id" } },
        { ruleId: "dalfox/cwe-79", level: "note", message: { text: "[I] Static analysis" }, locations: [{ physicalLocation: { artifactLocation: { uri: "http://shop.example.com/" } } }], properties: { type: "I" } },
      ],
    }],
  });
  const x = belt.xss_check.read("", sarif, fake().ask(made({ intensity: "intrusive" }), "1"), { url: "" });
  expect(x.found.map((f) => [f.ruleId, f.level, f.locations[0].physicalLocation.artifactLocation.uri])).toEqual([
    ["dalfox-xss-v", "error", "http://shop.example.com/search"],
    ["dalfox-xss-r", "note", "http://shop.example.com/item"],
  ]);
  expect(x.said).toMatchObject({ vulnerable: 1 });
  expect(belt.xss_check.read("", "", fake().ask(made({ intensity: "intrusive" }), "1"), { url: "" }).said).toMatchObject({ vulnerable: 0, clean: expect.any(String) });
  const log = `sqlmap identified the following injection point(s) with a total of 39 HTTP(s) requests:\n---\nParameter: id (GET)\n    Type: boolean-based blind\n    Title: AND boolean-based blind - WHERE or HAVING clause\n    Payload: id=1 AND 1806=1806\n---\nback-end DBMS: SQLite\n`;
  const s = belt.sqli_check.read("out", log, fake().ask(made({ intensity: "intrusive" }), "2"), { url: "http://shop.example.com/item?id=1" });
  expect(s.found).toEqual([expect.objectContaining({ ruleId: "sqlmap-sqli", level: "error", locations: [expect.objectContaining({ physicalLocation: expect.objectContaining({ artifactLocation: expect.objectContaining({ uri: "http://shop.example.com/item" }) }) })] })]);
  expect(s.found[0].message.text).toContain("nothing was read from the database");
  expect(s.said).toEqual({ vulnerable: [{ parameter: "id", place: "GET", type: "AND boolean-based blind - WHERE or HAVING clause", payload: "id=1 AND 1806=1806" }], database: "SQLite", requests: 39 });
  expect(belt.sqli_check.read("all tested parameters do not appear to be injectable", "", fake().ask(made({ intensity: "intrusive" }), "3"), { url: "http://shop.example.com/item?id=1" }).said).toMatchObject({ vulnerable: [], clean: "None of its parameters appears to be injectable." });
});

it("never builds a command line with a shell, or an option outside the tool's own", async () => {
  const deep = made({ intensity: "intrusive" });
  const tries: [Name, unknown][] = [
    ["port_scan", { targets: ["shop.example.com;rm -rf /"] }],
    ["http_probe", { urls: ["shop.example.com", "-silent", "-x http://evil/"] }],
    ["crawl", { url: "https://shop.example.com/", depth: 2, extra: "-proxy http://evil/" }],
    ["vuln_scan", { target: "https://shop.example.com/", pass: "exposures", severities: ["info", "low"] }],
    ["vuln_scan", { target: "https://shop.example.com/", pass: "all", etags: [] }],
    ["fuzz", { url: "https://shop.example.com/", list: "leaks", w: "/etc/passwd" }],
    ["xss_check", { url: "https://shop.example.com/?a=1", custom: "--custom-payload=/x" }],
    ["sqli_check", { url: "https://shop.example.com/?a=1", risk: 3 }],
  ];
  for (const [name, args] of tries) await expect(built(name, args, deep), name + " " + JSON.stringify(args)).rejects.toThrow();
  // What is built from good input is one program and its arguments: there is no shell to escape.
  for (const [name, args] of [["port_scan", { targets: ["shop.example.com"] }], ["http_probe", { urls: ["shop.example.com"] }], ["crawl", { url: "https://shop.example.com/" }], ["fuzz", { url: "https://shop.example.com/" }], ["xss_check", { url: "https://shop.example.com/?a=1" }], ["sqli_check", { url: "https://shop.example.com/?a=1" }], ["vuln_scan", { target: "https://shop.example.com/" }]] as [Name, unknown][]) {
    const { command } = await built(name, args, deep);
    expect(command.command?.length, name).toBeGreaterThan(1);
    // The one argument with lines in it is Xenon's own scan script.
    expect(command.command?.slice(name === "port_scan" ? 3 : 0).some((a) => /^[;&|`$><]/.test(a) || /\n/.test(a)), name).toBe(false);
  }
});
