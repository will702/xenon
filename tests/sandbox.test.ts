import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { available, openSandbox, safePath, tidy, type Sandbox } from "../packages/runner/sandbox.ts";
const problem = await available();
const ours = (id: string) =>
  execFileSync("docker", ["ps", "-aq", "--filter", "label=xenon.sandbox=" + id], { encoding: "utf8" }).trim();
it("accepts only plain paths inside the workspace", () => {
  expect(safePath("src/a b.ts")).toBe("src/a b.ts");
  for (const p of ["", "/etc/passwd", "../x", "a/../../x", "a//b", "./a", ".git/config", "a/.GIT/hooks/x", ".git./x", ".git /x", "a\\b", "c:x", "a\nb", "a\0"])
    expect(() => safePath(p), p).toThrow("not allowed");
});
it("never runs anything without Docker", async () => {
  const path = process.env.PATH;
  process.env.PATH = "/nowhere";
  try {
    await expect(openSandbox("node:24-slim")).rejects.toThrow("Nothing was run");
  } finally {
    process.env.PATH = path;
  }
});
describe.skipIf(problem)("sandbox", { timeout: 120000 }, () => {
  let box: Sandbox;
  const sh = (script: string, o: object = {}) => box.run({ command: ["sh", "-c", script], ...o });
  beforeAll(async () => {
    process.env.XENON_TEST_SECRET = "host-secret-value";
    box = await openSandbox("node:24-slim", { disk: 64, memory: 256, processes: 64, output: 2000 });
  }, 300000);
  afterAll(async () => {
    await box?.close();
    expect(ours(box.id)).toBe("");
  }, 60000);
  it("gives code no credentials, host files, privileges or Docker socket", async () => {
    const { output } = await sh(
      "id -u; grep -E 'CapEff|CapBnd|NoNewPrivs' /proc/self/status; env; ls -la /var/run/docker.sock /Users /home/*/.ssh /root 2>&1; touch /etc/x /usr/x 2>&1; cut -d' ' -f2,3 /proc/mounts; echo $SSH_AUTH_SOCK",
    );
    expect(output).toMatch(/^65532\n/);
    expect(output).toMatch(/CapEff:\s+0{16}/);
    expect(output).toMatch(/CapBnd:\s+0{16}/);
    expect(output).toMatch(/NoNewPrivs:\s+1/);
    expect(output).not.toMatch(/host-secret-value|XENON|SSH_AUTH|virtiofs|fakeowner/);
    expect(output).toContain("cannot access '/var/run/docker.sock'");
    expect(output.match(/Read-only file system/g)).toHaveLength(2);
  });
  it("has no network", async () => {
    const script = `const net=require("net");for(const [h,p] of [["1.1.1.1",443],["172.17.0.1",80],["192.168.65.254",80],["169.254.169.254",80]]){const s=net.connect(p,h);s.setTimeout(3000,()=>{console.log("closed");s.destroy()});s.on("connect",()=>console.log("OPEN "+h));s.on("error",()=>console.log("closed"))}`;
    const { output } = await box.run({ command: ["node", "-e", script] });
    expect(output.trim().split("\n")).toEqual(Array(4).fill("closed"));
  });
  it("keeps files between commands and caps the disk", async () => {
    await sh("echo one > a.txt");
    expect(String(await box.read("a.txt"))).toBe("one\n");
    await box.write("deep/b.txt", "two");
    expect((await sh("cat deep/b.txt")).output).toBe("two");
    expect((await sh("dd if=/dev/zero of=big bs=1M count=100; rm big")).output).toContain("No space left");
    expect((await sh("touch no.txt", { readOnly: true })).output).toContain("Read-only file system");
    // A link to a host path leads nowhere but into the container.
    await sh("ln -s /etc/hostname link; ln -s /Users up");
    expect(String(await box.read("link"))).not.toContain(execFileSync("hostname", { encoding: "utf8" }).trim());
    expect(await box.read("up/Shared")).toBeUndefined();
  });
  it("stops fork bombs, memory hogs, endless output and slow commands, then carries on", async () => {
    const bomb = await sh("for i in $(seq 1 300); do sleep 60 & done; wait", { ms: 5000 });
    expect(bomb.output + bomb.stopped).toMatch(/Cannot fork|time/);
    expect((await box.run({ command: ["node", "-e", "const a=[];for(;;)a.push(Buffer.alloc(2e7,1))"] })).stopped).toBe("memory");
    const slow = Date.now();
    expect((await sh("trap '' TERM; sleep 60", { ms: 1500 })).stopped).toBe("time");
    expect(Date.now() - slow).toBeLessThan(20000);
    const cancel = AbortSignal.timeout(1500);
    expect((await sh("sleep 60", { signal: cancel })).stopped).toBe("cancelled");
    const loud = await sh("yes | head -c 5000000; echo END");
    expect(loud.output.length).toBeLessThan(2200);
    expect(loud.output).toMatch(/bytes left out[\s\S]*END/);
    // Nothing survives into the next command.
    await sh("sleep 60 & echo started");
    expect((await sh("ls /proc | grep -c '^[0-9]'")).output.trim()).toMatch(/^[1-6]$/);
  });
  it("reaches only the listed hosts during an install, and not this machine", async () => {
    const server = createServer((_, res) => res.end("host")).listen(0, "0.0.0.0");
    await new Promise((done) => server.once("listening", done));
    const { port } = server.address() as { port: number };
    const script = `
const http=require("http"),net=require("net");
const via=(t)=>new Promise(r=>{const q=http.request({host:"proxy",port:3128,method:"CONNECT",path:t});q.on("connect",(a,s)=>{r(t.split(":")[0]+" "+a.statusCode);s.destroy()});q.on("error",e=>r(t+" "+e.code));q.end()});
const raw=(h,p)=>new Promise(r=>{const s=net.connect(p,h);s.setTimeout(3000,()=>{r(h+" closed");s.destroy()});s.on("connect",()=>{r(h+" OPEN");s.destroy()});s.on("error",()=>r(h+" closed"))});
(async()=>{for(const t of ["registry.npmjs.org:443","registry.npmjs.org:80","example.com:443","169.254.169.254:443","host.docker.internal:443"])console.log(await via(t));
const gw=require("os").networkInterfaces().eth0?.[0].address.replace(/\\d+$/,"1");
for(const h of ["1.1.1.1","host.docker.internal","192.168.65.254",gw])console.log(await raw(h,h==="1.1.1.1"?443:${port}))})()`;
    try {
      const { output } = await box.run({ command: ["node", "-e", script], network: ["registry.npmjs.org"] });
      expect(output).toContain("registry.npmjs.org 200");
      expect(output.match(/ 403/g)).toHaveLength(4);
      expect(output.match(/ closed/g)).toHaveLength(4);
      expect(output).not.toContain("OPEN");
    } finally {
      server.close();
    }
    await expect(box.run({ command: ["true"], network: ["evil.example,registry.npmjs.org"] })).rejects.toThrow("not valid");
    // It is off again afterwards.
    expect((await sh("ls /sys/class/net")).output).not.toContain("eth0");
  });
  it("installs real packages without running their scripts", async () => {
    await box.write("app/package.json", JSON.stringify({ name: "t", version: "1.0.0", dependencies: { "is-number": "7.0.0" }, scripts: { preinstall: "touch /work/OWNED" } }));
    const r = await box.run({
      command: ["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefix", "app"],
      network: ["registry.npmjs.org"],
    });
    expect(r.code, r.output).toBe(0);
    expect((await sh("cat app/node_modules/is-number/package.json | grep '\"version\"'; ls OWNED")).output).toMatch(/7\.0\.0[\s\S]*No such file/);
  });
  it("clears up after a runner that was killed", async () => {
    const other = await openSandbox("node:24-slim", { life: 1000 });
    await new Promise((done) => setTimeout(done, 2500));
    const left = (kind: string) => execFileSync("docker", [kind, "ls", "-q", "--filter", "label=xenon.sandbox"], { encoding: "utf8" });
    // It may still be starting, as far as anyone can tell.
    await tidy();
    expect(left("volume")).toContain(other.id);
    await tidy(1000);
    expect(left("volume")).not.toContain(other.id);
    // The one still in use is left alone.
    expect(left("volume")).toContain(box.id);
    expect((await sh("echo fine")).output).toBe("fine\n");
  });
});
