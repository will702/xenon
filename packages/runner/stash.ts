import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { arch } from "node:process";
import { join } from "node:path";
const kind = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : "";
/**
 * What the belt needs that does not come as an image: one file from one address, taken once and
 * kept under `belt/` of the runner's home. It is kept only while it hashes to what is written
 * here, and it is never opened on this machine: it goes into the sandbox, where it is unpacked.
 */
export const files = {
  ffuf: {
    address: kind ? `https://github.com/ffuf/ffuf/releases/download/v2.3.0/ffuf_2.3.0_linux_${kind}.tar.gz` : "",
    sha256: kind === "amd64" ? "b2a3c725fcb9da175159682f54d6e9149f2905b00d84d155e7efc5d599975ceb" : "e2d712615d53da797ee929006e41f2df5a7960a5353133db9c150ddaa22ae4e8",
  },
  sqlmap: {
    address: kind ? "https://github.com/sqlmapproject/sqlmap/archive/refs/tags/1.10.tar.gz" : "",
    sha256: "aea3bf921d9a2466bc0e33cf43bc941f527eabf7981ec1de104220def3a1cba4",
  },
  templates: {
    address: kind ? "https://github.com/projectdiscovery/nuclei-templates/archive/refs/tags/v10.5.4.tar.gz" : "",
    sha256: "403b5f3f23386ff59f044f374206125f75d8f777af844c53af12e498a8dc88e2",
  },
} as const;
export type Stash = keyof typeof files;
/** The largest file that is accepted: these are a few megabytes each. */
const most = 200 << 20;
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
export const place = (name: Stash, home: string) => join(home, "belt", name + ".tar.gz");
/** Whether a file is here and what it should be. */
export function have(name: Stash, home: string) {
  try {
    return digest(readFileSync(place(name, home))) === files[name].sha256;
  } catch {
    return false;
  }
}
/**
 * The kept file, only when it is here and what its hash says. Nothing is downloaded: an engagement
 * is not the moment to fetch something from the internet, and a call that waits on a download
 * cannot be called off.
 */
export function held(name: Stash, home: string): Buffer {
  let data: Buffer;
  try {
    data = readFileSync(place(name, home));
  } catch {
    throw Error("The " + name + " file is not on this machine. Run: xenon runner belt --get");
  }
  if (digest(data) !== files[name].sha256) throw Error("The " + name + " file kept here is not what was expected. Run: xenon runner belt --get");
  return data;
}
/**
 * The kept file, downloaded first when it is missing or changed. Nothing is kept that is not
 * what its hash says, so a changed file is never unpacked. `expected` is for a test.
 */
export async function keep(name: Stash, home: string, get: typeof fetch = fetch, expected: string = files[name].sha256): Promise<Buffer> {
  const f = files[name];
  if (!f.address) throw Error("This machine's processor is not one the belt has " + name + " for.");
  let data: Buffer | undefined;
  try {
    data = readFileSync(place(name, home));
  } catch {
    // Not here yet.
  }
  if (data && digest(data) === expected) return data;
  const res = await get(f.address, { redirect: "follow", signal: AbortSignal.timeout(10 * 60000) });
  if (!res.ok) throw Error(name + " could not be downloaded (" + res.status + ").");
  const got = Buffer.from(await res.arrayBuffer());
  if (got.length > most || digest(got) !== expected)
    throw Error("What came back for " + name + " is not what was expected. Nothing was kept.");
  mkdirSync(join(home, "belt"), { recursive: true, mode: 0o700 });
  const file = place(name, home);
  const temp = file + "." + crypto.randomUUID();
  writeFileSync(temp, got, { mode: 0o600, flag: "wx" });
  renameSync(temp, file);
  return got;
}
