import { sha256 } from "../shared/seal.ts";
/** Everything an approval is bound to. If any of it changes, the approval is void. */
export type Approval = {
  /** Also the single-use nonce. */
  id: string;
  user: string;
  space: string;
  job: string;
  step: number;
  action: string;
  repository: string;
  domain: string;
  environment: string;
  /** Commits before and after the change. */
  base: string;
  target: string;
  /** Hash of the exact plan that was shown. */
  plan: string;
  expires: number;
};
const order = [
  "id", "user", "space", "job", "step", "action", "repository", "domain",
  "environment", "base", "target", "plan", "expires",
] as const;
/** The one way to write an approval down. This text is what gets signed. */
export const approvalText = (a: Approval) =>
  JSON.stringify(["xenon-approval-1", ...order.map((k) => a[k])]);
export function readApproval(text: string): Approval {
  const [format, ...values] = JSON.parse(text) as unknown[];
  if (format !== "xenon-approval-1" || values.length !== order.length)
    throw Error("unknown approval format");
  return Object.fromEntries(order.map((k, i) => [k, values[i]])) as Approval;
}
/** The passkey signs this as its challenge, so the signature covers the whole text.
 * A runner can check it against a passkey it already knows, without the server. */
export async function approvalChallenge(text: string) {
  const hex = await sha256(text);
  const raw = hex.match(/../g)!.map((h) => String.fromCharCode(parseInt(h, 16))).join("");
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
