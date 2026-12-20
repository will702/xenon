import { useCallback, useEffect, useState } from "react";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import type { View } from "../../../packages/shared/state.ts";
import { plural, request, type Sync } from "./lib.ts";

type Info = {
  enabled: boolean;
  signedIn?: boolean;
  recent?: boolean;
  passkeys?: number[];
  workspaces?: { id: string; name: string; open: boolean }[];
};
const post = (step: string, body: object = {}) => request("account/" + step, body);

export function Account({ state, sync }: { state: View; sync: Sync }) {
  const [info, setInfo] = useState<Info>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(
    () => request("account").then((v) => setInfo(v as Info), () => setInfo(undefined)),
    [],
  );
  useEffect(() => void load(), [load, state]);
  if (!info?.enabled) return null;

  const act = async (name: string, work: () => Promise<unknown>) => {
    setBusy(name);
    setError("");
    try {
      await work();
      await sync();
      await load();
    } catch (e) {
      const { name: kind, message } = e as Error;
      setError(
        kind === "NotAllowedError" || kind === "AbortError"
          ? "The passkey request was cancelled or timed out."
          : kind === "InvalidStateError"
            ? "This device already has a passkey for this account."
            : message,
      );
    } finally {
      setBusy("");
    }
  };
  const signIn = async () =>
    post("signin", await startAuthentication({ optionsJSON: (await post("signin-options")) as never }));
  const register = async (name: string) =>
    post("register", await startRegistration({ optionsJSON: (await post("register-options", { name })) as never }));
  /** Deleting and adding passkeys need a check from the last ten minutes. */
  const confirmed = async (work: () => Promise<unknown>) => {
    if (!info.recent) await signIn();
    return work();
  };
  const text = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name));
  const supported = browserSupportsWebAuthn();
  return (
    <section className="xe-connect-card" aria-labelledby="account-title">
      <h2 id="account-title">Account</h2>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!supported ? (
        <p>This browser does not support passkeys, so this workspace stays temporary.</p>
      ) : !info.signedIn ? (
        <>
          <p>
            This is a guest workspace. It opens only in this browser and expires
            after 30 days. A passkey keeps it, with its full log, and lets you
            open it on other devices.
          </p>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              const name = text(e.currentTarget, "name");
              act("register", () => register(name));
            }}
          >
            <label>
              Name for the passkey
              <input name="name" maxLength={60} defaultValue="Xenon" required />
            </label>
            <button type="submit" className="button primary" disabled={!!busy}>
              {busy === "register" ? "Waiting for your passkey" : "Keep this workspace"}
            </button>
          </form>
          <p className="hint">
            The name is only shown by your password manager. Xenon stores no
            name or email, so a lost passkey cannot be recovered. Add a second
            one after you sign in.
          </p>
          <div className="actions">
            <button
              type="button"
              className="button quiet"
              disabled={!!busy}
              onClick={() => act("signin", signIn)}
            >
              {busy === "signin" ? "Waiting for your passkey" : "Sign in to an existing account"}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Signed in with {plural(info.passkeys!.length, "passkey")}.
            {info.passkeys!.length === 1 &&
              " If you lose it, nobody can recover this account, so add a second one."}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button quiet"
              disabled={!!busy}
              onClick={() => act("passkey", () => confirmed(() => register("Xenon")))}
            >
              {busy === "passkey" ? "Waiting for your passkey" : "Add a passkey"}
            </button>
            <button
              type="button"
              className="button quiet"
              disabled={!!busy}
              onClick={() => act("signout", () => post("signout"))}
            >
              Sign out
            </button>
          </div>
          <h3>Workspaces</h3>
          <ul className="workspaces">
            {info.workspaces!.map((w) => (
              <li key={w.id}>
                <span>{w.name}</span>
                {w.open ? (
                  <span className="hint">Open now</span>
                ) : (
                  <button
                    type="button"
                    className="text-button"
                    disabled={!!busy}
                    aria-label={"Open " + w.name}
                    onClick={() => act("open", () => post("open", { space: w.id }))}
                  >
                    Open
                  </button>
                )}
              </li>
            ))}
          </ul>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                name = text(form, "name");
              act("create", () => post("create", { name })).then(() => form.reset());
            }}
          >
            <label>
              New workspace
              <input name="name" maxLength={60} required />
            </label>
            <button type="submit" className="button" disabled={!!busy}>
              Create
            </button>
          </form>
          <details>
            <summary>Delete {state.project}</summary>
            <p>
              This deletes the workspace, its reports, tickets and log. It
              cannot be undone.
            </p>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  confirm = text(form, "confirm");
                act("remove", () => confirmed(() => post("remove", { confirm }))).then(() => form.reset());
              }}
            >
              <label>
                Type {state.project} to confirm
                <input name="confirm" autoComplete="off" required />
              </label>
              <button type="submit" className="button" disabled={!!busy}>
                Delete workspace
              </button>
            </form>
          </details>
        </>
      )}
    </section>
  );
}
