import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Charter } from "./charter.ts";
import type { McpServer } from "./mcp.ts";
import { allowed } from "../policy/index.ts";
import { exec } from "./exec.ts";
import { here } from "./sandbox.ts";
import type { Network } from "./sandbox.ts";

/**
 * The servers of MCP that Xenon ships an image for. Each is built from this repository by
 * `xenon runner belt --get`: the server at one version, checked by the integrity its registry entry
 * names, and whatever it needs to run.
 */
export const servers = {
  // Chrome DevTools' own server and Chrome for Testing, for Linux x64 and arm64.
  chrome: { image: "xenon/chrome:1.17.0", file: "docker/chrome.Dockerfile" },
  // REA with Ghidra behind it, for Linux x64: Ghidra's decompiler is built for Linux x64 and Windows.
  rea: { image: "xenon/rea:7.2.0", file: "docker/rea.Dockerfile" },
} as const;
export type Server = keyof typeof servers;
const root = fileURLToPath(new URL("../../", import.meta.url));
/** An image as Docker names it: a registry, perhaps with a port; a path; a tag or a digest; and nothing else. */
const picture =
  /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*(:[0-9]{1,5})?\/)?[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[\w.-]{1,100})?(?:@sha256:[a-f0-9]{64})?$/;
const one = z.string().regex(picture, "Give an image name.");
const file = z
  .object({ chrome: z.object({ image: one }).strict().optional(), rea: z.object({ image: one }).strict().optional() })
  .strict();
/**
 * The image of each server, as `<home>/mcp.json` says it. A server left out of the file uses the image
 * built here. The file can say an image for a server and nothing else.
 */
export function images(home: string): Record<Server, string> {
  const out = { chrome: servers.chrome.image, rea: servers.rea.image };
  const at = join(home, "mcp.json");
  if (!existsSync(at)) return out;
  let read: unknown;
  try {
    read = JSON.parse(readFileSync(at, "utf8"));
  } catch {
    throw Error(at + " is not JSON.");
  }
  const parsed = file.safeParse(read);
  if (!parsed.success) throw Error(at + " names an image for each server, and nothing else: " + z.prettifyError(parsed.error).slice(0, 200));
  return { chrome: parsed.data.chrome?.image ?? out.chrome, rea: parsed.data.rea?.image ?? out.rea };
}
/** The servers this machine can start: each whose image is here. */
export async function present(home: string, look: (image: string) => Promise<boolean> = here): Promise<Server[]> {
  const all = images(home);
  const out: Server[] = [];
  for (const name of Object.keys(servers) as Server[]) if (await look(all[name])) out.push(name);
  return out;
}
/** What one server still needs before it can start here. */
export const needed = async (name: Server, home: string, look: (image: string) => Promise<boolean> = here): Promise<string[]> =>
  (await look(images(home)[name])) ? [] : [images(home)[name]];
/** Build the image of one server from this repository. It downloads what the image is made of, so it is never done in an engagement. */
export async function build(name: Server, home: string, go: (bin: string, args: string[], o?: { ms?: number }) => Promise<{ code: number; err: string }> = exec) {
  const image = images(home)[name];
  const r = await go("docker", ["build", "-q", "-f", join(root, servers[name].file), "-t", image, join(root, "docker")], { ms: 60 * 60000 });
  if (r.code) throw Error("The image " + image + " could not be built: " + r.err.trim().split("\n").pop()?.slice(0, 300));
}

/**
 * What the browser does only at intrusive: it sends the target input, as a click on a button, a filled
 * field, or a script of the model's run in the page does.
 */
export const hands = new Set(["click", "drag", "fill", "fill_form", "handle_dialog", "hover", "press_key", "type_text", "evaluate_script"]);
/** The browser as a tool of the engagement, from the intensity that signed. */
export const rank: Record<Charter["intensity"], number> = { passive: 0, standard: 1, intrusive: 2 };
/**
 * The browser of an engagement: Chrome DevTools' own server, on the engagement's network and behind its
 * proxy, so a page can take it nowhere the charter does not cover. It is started by the caller as a
 * process; `kill` ends it for good.
 */
export async function browser(
  net: Network,
  c: Charter,
  image: string,
): Promise<{ server: McpServer; kill(): Promise<void> }> {
  const full = c.intensity === "intrusive";
  const made = await net.serve({
    image,
    command: [
      "chrome-devtools-mcp",
      "--headless",
      "--isolated",
      "--executablePath",
      "/opt/chrome/chrome/chrome",
      // Chrome's own sandbox needs what the cage drops. The cage is its boundary then: it runs as nobody in
      // particular, with nothing to write to but memory, and no way out but the proxy.
      "--chromeArg=--no-sandbox",
      "--proxyServer",
      net.proxy,
      "--viewport",
      "1280x720",
      // One page at a time, as every tool of the belt is one call at a time.
      "--no-page-id-routing",
      // Nothing of the target goes to anyone else: no statistics, and no address of its to a performance service.
      "--no-usage-statistics",
      "--no-performance-crux",
      // The browser opens no file of its own.
      "--no-file-navigations",
      // What a page sent and received is evidence, and less of it is a secret.
      "--redact-network-headers",
      // From standard a visitor's browser is what it is: no input is sent, and no script of a model's runs in the page.
      ...(full ? [] : ["--categoryInput=false", "--no-javascript-evaluation"]),
    ],
  });
  return {
    server: {
      name: "chrome",
      command: made.command,
      allow: (tool) => allowed("agent:pentest", "chrome__" + tool),
      least: (tool) => (hands.has(tool) ? "intrusive" : "standard"),
      ms: 60000,
      max: 60000,
    },
    kill: made.kill,
  };
}
