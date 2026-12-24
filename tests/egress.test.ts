import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { available, checkRules, openSandbox, type Sandbox, type ScopeRules } from "../packages/runner/sandbox.ts";
import { covered, rulesFor } from "../packages/runner/scope.ts";

const problem = await available();
const ours = (id: string, kind = "ps") =>
  execFileSync("docker", [kind, ...(kind === "ps" ? [] : ["ls"]), "--format", "{{.Names}}", "--filter", "label=xenon.sandbox=" + id], {
    encoding: "utf8",
  }).trim();

it("pins only public IPv4 answers and takes the ports from the intensity", async () => {
  const r = await rulesFor([{ kind: "host", host: "example.com" }], "passive", {
    resolve: async () => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:193"],
  });
  expect(r.hosts).toEqual(["example.com"]);
  expect(r.pinned).toEqual({ "example.com": ["93.184.216.34"] });
  expect(r.ports).toEqual([80, 443, 3000, 5000, 8000, 8008, 8080, 8081, 8443, 8888]);
  const open = await rulesFor([], "intrusive", { resolve: async () => [] });
  expect(open.ports.length).toBe(10000);
  expect(open.ports[0]).toBe(1);
  expect(open.ports.at(-1)).toBe(10000);
  const mid = (await rulesFor([], "standard", { resolve: async () => [] })).ports;
  expect(mid).toContain(22);
  expect(mid).toContain(8443);
  expect(mid).not.toContain(8444);
});

it("refuses a private answer unless it is a lab address, and a name with only IPv6", async () => {
  const target = [{ kind: "host", host: "example.com" }] as const;
  await expect(rulesFor([...target], "passive", { resolve: async () => ["192.168.1.10"] })).rejects.toThrow("not on the public internet");
  await expect(rulesFor([...target], "passive", { resolve: async () => ["2606:2800:220:1:248:1893:25c8:193"] })).rejects.toThrow("IPv4");
  const lab = await rulesFor([...target], "passive", { resolve: async () => ["192.168.1.10"], lab: ["192.168.1.10"] });
  expect(lab.pinned).toEqual({ "example.com": ["192.168.1.10"] });
});

it("pins the domain of a wildcard when it resolves publicly, leaving what is found under it to the proxy", async () => {
  const wild = [{ kind: "wildcard", domain: "example.com" } as const];
  const r = await rulesFor([...wild], "standard", { resolve: async () => ["93.184.216.34"] });
  expect(r.hosts).toEqual(["*.example.com"]);
  expect(r.pinned).toEqual({ "example.com": ["93.184.216.34"] });
  // An address that is not public is not pinned, and a name that does not answer is simply not pinned.
  expect((await rulesFor([...wild], "passive", { resolve: async () => ["10.0.0.1"] })).pinned).toEqual({});
  expect((await rulesFor([...wild], "passive", { resolve: async () => { throw Error("no such name"); } })).pinned).toEqual({});
  // Every level's whole set of ports fits the rules the sandbox accepts.
  for (const intensity of ["passive", "standard", "intrusive"] as const) {
    const all = await rulesFor([], intensity, { resolve: async () => [] });
    expect(() => checkRules({ hosts: ["*.example.com"], ports: all.ports })).not.toThrow();
  }
});

it("tells whether a host is covered by rules' hosts", () => {
  const hosts = ["example.com", "*.shop.example", "8.8.8.0/24"];
  for (const hit of ["example.com", "EXAMPLE.com.", "shop.example", "a.shop.example", "b.a.shop.example", "8.8.8.8"])
    expect(covered(hosts, hit), hit).toBe(true);
  for (const miss of ["a.example.com", "shop.example.org", "evilshop.example", "8.8.9.8", "not-an-address"])
    expect(covered(hosts, miss), miss).toBe(false);
});

it("refuses invalid scope rules and accepts good ones", () => {
  const good: ScopeRules = { hosts: ["example.com", "*.shop.example", "8.8.8.0/24"], ports: [80, 443], rps: 5, pinned: { "a.example": ["1.2.3.4"] } };
  expect(checkRules(good)).toEqual(good);
  const bad = (r: object) => expect(() => checkRules(r as ScopeRules), JSON.stringify(r)).toThrow("not valid");
  bad({ hosts: ["a b.com"], ports: [443] });
  bad({ hosts: ["bad_host.example.com"], ports: [443] });
  bad({ hosts: ["*.com"], ports: [443] });
  bad({ hosts: ["1.2.3.4/33"], ports: [443] });
  bad({ hosts: ["example.com"], ports: [0] });
  bad({ hosts: ["example.com"], ports: [443.5] });
  bad({ hosts: ["example.com"], ports: [] });
  bad({ hosts: [], ports: [443] });
  bad({ hosts: ["example.com"], ports: [443], rps: 0 });
  bad({ hosts: ["example.com"], ports: [443], pinned: { "lab.internal": ["999.1.1.1"] } });
  bad({ hosts: ["example.com"], ports: [443], extra: 1 });
});

describe.skipIf(problem)("egress", { timeout: 120000 }, () => {
  let box: Sandbox;
  beforeAll(async () => {
    box = await openSandbox("node:24-slim", { disk: 64, memory: 256, processes: 64, output: 2000 });
  }, 300000);
  afterAll(async () => {
    await box?.close();
    expect(ours(box.id)).toBe("");
  }, 60000);
  const via = (targets: string[]) => `
const http=require("http");
const via=(t)=>new Promise(r=>{const q=http.request({host:"proxy",port:3128,method:"CONNECT",path:t});q.on("connect",(a,s)=>{r(t+" "+a.statusCode);s.destroy()});q.on("error",e=>r(t+" ERR "+e.code));q.end()});
(async()=>{for(const t of ${JSON.stringify(targets)})console.log(await via(t));process.exit(0)})()`;
  const get = (urls: string[]) => `
const http=require("http");
const get=(u)=>new Promise(r=>{const q=http.request({host:"proxy",port:3128,path:u,method:"GET",headers:{host:new URL(u).host,accept:"*/*"}});q.on("response",async(a)=>{let b="";for await(const c of a)b+=c;r(a.statusCode+" "+(a.headers.location||"")+" "+b.slice(0,60).replace(/\\s+/g," "))});q.on("error",e=>r("ERR "+e.code));q.end()});
(async()=>{for(const u of ${JSON.stringify(urls)})console.log(await get(u));process.exit(0)})()`;

  it("tunnels only in-scope names on allowed ports, and keeps a log of its decisions", async () => {
    const net = await box.scope({ hosts: ["example.com"], ports: [443] });
    try {
      const { output } = await net.run({
        command: ["node", "-e", via(["example.com:443", "example.com:8080", "registry.npmjs.org:443", "10.0.0.5:443"])],
      });
      expect(output).toContain("example.com:443 200");
      expect(output).toContain("example.com:8080 403");
      expect(output).toContain("registry.npmjs.org:443 403");
      expect(output).toContain("10.0.0.5:443 403");
      const j = JSON.parse(await net.log());
      expect(j.allowed + j.blocked).toBe(j.lines.length);
      expect(j.allowed).toBeGreaterThan(0);
      expect(j.blocked).toBeGreaterThan(0);
      expect(j.lines.every((l: { at: number; host: string; port: number; ok: boolean; why: string }) =>
        typeof l.at === "number" && typeof l.why === "string" && l.why.length > 0)).toBe(true);
      expect(j.lines.some((l: { host: string; port: number; ok: boolean }) => l.ok && l.host === "example.com" && l.port === 443)).toBe(true);
      expect(j.lines.some((l: { host: string; ok: boolean }) => !l.ok && l.host === "registry.npmjs.org")).toBe(true);
    } finally {
      await net.close();
    }
  });

  it("forwards an absolute-URI request in scope and refuses one out of scope", async () => {
    const net = await box.scope({ hosts: ["example.com"], ports: [80] });
    try {
      const { output } = await net.run({ command: ["node", "-e", get(["http://example.com/", "http://registry.npmjs.org/"])] });
      const [inside, outside] = output.trim().split("\n");
      expect(inside).toMatch(/^[23]\d\d /);
      expect(outside).toMatch(/^403 /);
    } finally {
      await net.close();
    }
  });

  it("resolves a name found under a wildcard itself, and nothing that is not under it", async () => {
    const net = await box.scope({ hosts: ["*.example.com"], ports: [443] });
    try {
      const { output } = await net.run({
        command: ["node", "-e", via(["example.com:443", "www.example.com:443", "sub.example.org:443", "notexample.com:443", "127.0.0.1:443"])],
      });
      expect(output).toContain("example.com:443 200");
      expect(output).toContain("www.example.com:443 200");
      expect(output).toContain("sub.example.org:443 403");
      // A wildcard needs the dot: a name that merely ends the same way is not under it.
      expect(output).toContain("notexample.com:443 403");
      // Nor is a literal address ever covered by a name.
      expect(output).toContain("127.0.0.1:443 403");
    } finally {
      await net.close();
    }
  });

  it("reaches a lab container through a pinned address, and blocks a listed name without a pin", async () => {
    const server = createServer((_, res) => res.end("lab-body-here")).listen(0, "0.0.0.0");
    await new Promise((done) => server.once("listening", done));
    const { port } = server.address() as { port: number };
    const gw = execFileSync(
      "docker",
      ["run", "--rm", "node:24-slim", "node", "-e", 'require("dns").lookup("host.docker.internal",(e,a)=>{console.log(e?"":a);process.exit(e?1:0)})'],
      { encoding: "utf8" },
    ).trim();
    expect(gw).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    const net = await box.scope({ hosts: ["lab.internal", "example.com"], ports: [port], pinned: { "lab.internal": [gw] } });
    try {
      const script = `
const http=require("http");
const get=(u)=>new Promise(r=>{const q=http.request({host:"proxy",port:3128,path:u,method:"GET"});q.on("response",async(a)=>{let b="";for await(const c of a)b+=c;r(a.statusCode+" "+b.slice(0,40).replace(/\\s+/g," "))});q.on("error",e=>r("ERR "+e.code));q.end()});
const via=(t)=>new Promise(r=>{const q=http.request({host:"proxy",port:3128,method:"CONNECT",path:t});q.on("connect",(a,s)=>{r(t+" "+a.statusCode);s.destroy()});q.on("error",e=>r(t+" ERR"));q.end()});
(async()=>{console.log(await get("http://lab.internal:${port}/"));console.log(await via("example.com:443"));process.exit(0)})()`;
      const { output } = await net.run({ command: ["node", "-e", script] });
      expect(output).toContain("lab-body-here");
      expect(output).toContain("example.com:443 403");
    } finally {
      await net.close();
      server.close();
    }
  });

  it("paces new tunnels to five a second when RPS is set", async () => {
    const net = await box.scope({ hosts: ["example.com"], ports: [443], rps: 5 });
    try {
      const script = `
const http=require("http");
const one=()=>new Promise(r=>{const q=http.request({host:"proxy",port:3128,method:"CONNECT",path:"example.com:443"});q.on("connect",(a,s)=>{r(String(a.statusCode));s.destroy()});q.on("error",()=>r("ERR"));q.end()});
(async()=>{const t0=Date.now();const out=await Promise.all(Array.from({length:20},one));console.log(out.join(",")+" "+(Date.now()-t0));process.exit(0)})()`;
      const { output } = await net.run({ command: ["node", "-e", script] });
      const [codes, ms] = output.trim().split(" ");
      expect(codes.split(",")).toEqual(Array(20).fill("200"));
      expect(Number(ms)).toBeGreaterThanOrEqual(2900);
      expect(Number(ms)).toBeLessThan(30000);
    } finally {
      await net.close();
    }
  });

  it("closes the network and proxy, after which a legacy run still works", async () => {
    const net = await box.scope({ hosts: ["example.com"], ports: [443] });
    await net.close();
    expect(ours(box.id)).toBe("xenon-" + box.id + "-keeper");
    expect(ours(box.id, "network")).toBe("");
    const r = await box.run({ command: ["true"], network: ["registry.npmjs.org"] });
    expect(r.code, r.output).toBe(0);
    expect(ours(box.id, "network")).toBe("");
  });
});
