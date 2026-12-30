import { isHost } from "../providers/address.ts";
/**
 * A repository to scan, as people paste it: https on a public host, a path of at least
 * owner/name, nothing else. Never a folder on the runner's machine. No Node imports: the
 * server checks it too. Returns it without a trailing slash or `.git`.
 */
export function repoUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw Error("Paste the repository's https address, like https://github.com/org/repo.");
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  const parts = path.split("/").filter(Boolean);
  if (
    url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash ||
    !isHost(url.hostname) || parts.length < 2 || parts.length > 10 || !parts.every((p) => /^[\w.-]{1,100}$/.test(p) && !/^\.+$/.test(p))
  )
    throw Error("Paste the repository's https address on a public host, like https://github.com/org/repo.");
  return "https://" + url.hostname + "/" + parts.join("/");
}
