#!/usr/bin/env node
// Checks a ledger downloaded from Xenon. Works offline and needs no packages or server.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyChain, type Entry } from "../../packages/shared/seal.ts";
import {
  checkAnchors,
  logged,
  type Body,
  type LogEntry,
  type Signed,
} from "../../packages/shared/checkpoint.ts";
const usage = `Usage: node apps/verify/main.ts ledger.json [--receipt hash] [--key publisher.pem [--checkpoints folder]]

  ledger.json     The file from "Download log" on the Ledger page
  --receipt       A hash from a receipt you saved earlier
  --key           The publisher's public keys. Get them from the public repository,
                  not from the server you are checking
  --checkpoints   The checkpoints folder of a clone of that repository

Exit codes: 0 everything you asked for matches, 1 broken, 2 could not run,
3 not covered by any checkpoint, so it may be new or rebuilt`;
type File = {
  entries: Entry[];
  state?: string;
  checkpoint?: { body: string; signature: string; key: string; log: LogEntry | null } | null;
};
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args.splice(at, 2)[1];
};
const keyFile = option("--key"),
  receipt = option("--receipt"),
  folder = option("--checkpoints");
const broken = (message: string): never => {
  console.log("BROKEN  " + message);
  process.exit(1);
};
try {
  if (args.length !== 1 || args[0].startsWith("-") || (folder && !keyFile)) throw Error(usage);
  const { entries, state, checkpoint } = JSON.parse(readFileSync(args[0], "utf8")) as File;
  const chain = await verifyChain(entries, state);
  if (!chain.ok)
    broken(chain.broken === undefined ? "Nothing in this ledger is sealed." : `Entry ${chain.broken}. ${chain.reason}`);
  const last = entries.at(-1)!;
  console.log(`OK      ${chain.sealed} sealed entries link together, up to entry ${last.version}.`);
  if (chain.unsealed)
    console.log(`NOTE    ${chain.unsealed} entries from before sealing cannot be checked.`);
  if (state === undefined)
    console.log("NOTE    The file has no workspace content, so changes made without an entry would not show.");
  if (receipt !== undefined) {
    const found = entries.find((e) => e.hash && e.hash === receipt.trim().toLowerCase());
    if (!found) broken("No entry matches your receipt.");
    console.log(`OK      Your receipt matches entry ${found!.version}.`);
  }
  if (!keyFile) {
    if (receipt === undefined)
      console.log("NOTE    Without --key or --receipt this cannot show whether the server rebuilt the whole ledger.");
  } else {
    const keys = [...readFileSync(keyFile, "utf8").matchAll(/-----BEGIN PUBLIC KEY-----([^-]+)/g)].map(
      (m) => m[1].replace(/\s/g, ""),
    );
    const { body, signature, key } = checkpoint ?? {};
    const own = body && signature && key ? { body, signature, key } : undefined;
    const published: Signed[] = folder
      ? readdirSync(folder)
          .filter((f) => /^\d+\.json$/.test(f))
          .sort()
          .map((f) => JSON.parse(readFileSync(join(folder, f), "utf8")))
      : [];
    if (!published.length && (folder || !own)) throw Error("There are no checkpoints to compare with.");
    const number = (s: Signed) => (JSON.parse(s.body) as Body).n;
    if (folder && number(published[0]) !== 1) broken("The first published checkpoint is missing.");
    let through: number | undefined;
    // The server's own copy is checked too: it may be the one in the transparency log.
    for (const files of [published, own ? [own] : []]) {
      const found = await checkAnchors(entries, files, keys);
      if (!found.ok) broken(found.reason!);
      if (files === published || !folder) through = found.through;
    }
    if (folder && own && published.find((p) => number(p) === number(own))?.body !== own.body)
      broken("The server's checkpoint is not the one that was published.");
    if (through === undefined) {
      console.log("UNPROVEN No checkpoint covers this ledger. It is too new, a guest ledger, or it was rebuilt.");
      process.exitCode = 3;
    } else {
      console.log(`OK      Published checkpoints match, up to entry ${through}.`);
      if (last.version > through)
        console.log(`NOTE    Entries after ${through} could still be rewritten by the server.`);
    }
    if (!folder)
      console.log("NOTE    That checkpoint came from the server. Use --checkpoints to compare with the public copy.");
    if (own && checkpoint?.log) {
      const when = await logged(own, checkpoint.log);
      if (!when) broken("The transparency log did not sign this checkpoint.");
      console.log(`OK      The public transparency log held the checkpoint at ${when!.toISOString()}.`);
    }
  }
} catch (e) {
  console.error((e as Error).message);
  process.exit(2);
}
