import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { checkBase } from "../providers/address.ts";
import { providers, type Engine, type Provider } from "../providers/types.ts";
import { project, type Project } from "./session.ts";
/** Everything the runner keeps on this machine. */
export const home = process.env.XENON_HOME ?? join(homedir(), ".xenon");
/** For reading and pushing over HTTPS, at one host. The sandbox and the server never get it. */
export const token = process.env.XENON_GIT_TOKEN
  ? { value: process.env.XENON_GIT_TOKEN, host: process.env.XENON_GIT_TOKEN_HOST ?? "github.com" }
  : undefined;
export function projects(): Record<string, Project> {
  const file = join(home, "projects.json");
  return existsSync(file)
    ? z.record(z.string().regex(/^[\w-]{1,60}$/), project).parse(JSON.parse(readFileSync(file, "utf8")))
    : {};
}
/** The model for fixes. Its key stays in the supervisor, like the Git token. */
export function engine(env = process.env): Engine {
  const { XENON_MODEL_PROVIDER: provider, XENON_MODEL: model, XENON_MODEL_KEY: key, XENON_MODEL_BASE: given } = env;
  if (!providers.includes(provider as Provider) || !model)
    throw Error("Set XENON_MODEL_PROVIDER (" + providers.join(", ") + "), XENON_MODEL and XENON_MODEL_KEY.");
  if (provider !== "compatible") {
    if (!key) throw Error("Set XENON_MODEL_KEY.");
    return { provider: provider as Provider, model, key };
  }
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(given ?? "");
  return { provider, model, key: key ?? "none", base: local ? given!.replace(/\/$/, "") : checkBase(given ?? ""), local };
}
