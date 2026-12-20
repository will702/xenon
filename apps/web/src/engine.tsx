import { useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import { limits } from "../../../packages/agent/limits.ts";
import { checked, find, models, names } from "../../../packages/providers/models.ts";
import { providers, type Provider } from "../../../packages/providers/types.ts";
import type { Sync } from "./lib.ts";
import { Code } from "./parts.tsx";

const tests = [
  ["tools", "Tool calls"],
  ["usage", "Usage reporting"],
  ["structured", "Structured output"],
  ["streaming", "Streaming"],
] as const;

export function Engine({ state, busy, sync }: { state: View; busy: string; sync: Sync }) {
  const { engine, connection } = state;
  const { own, custom } = engine.allows;
  const [provider, setProvider] = useState<Provider>(connection?.provider ?? "anthropic");
  const [model, setModel] = useState(connection?.model ?? models.anthropic[0].id);
  const known = find({ provider, model });
  return (
    <section className="xe-connect-card" aria-labelledby="engine-title">
      <h2 id="engine-title">Analysis engine</h2>
      {engine.source === "own" ? (
        <p>
          This workspace uses {engine.name}, model <code>{engine.model}</code>
          {engine.saved && ", with a saved key"}.
        </p>
      ) : engine.source === "server" ? (
        <p>
          This server supplies {engine.name}, model <code>{engine.model}</code>.
        </p>
      ) : (
        <p>Fixed local rules are doing the ranking. No model is connected.</p>
      )}
      {engine.blocked && <p className="alert">{engine.blocked}</p>}
      {engine.source === "own" && connection && (
        <>
          {connection.tested && !connection.tested.error && (
            <dl className="tests">
              {tests.map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{connection.tested![key] ? "Works" : "Did not work"}</dd>
                </div>
              ))}
            </dl>
          )}
          {connection.tested?.error && <p className="alert">{connection.tested.error}</p>}
          <div className="actions">
            <button type="button" className="button" disabled={!!busy} onClick={() => sync("probe")}>
              {busy === "probe" ? "Testing" : "Test connection"}
            </button>
            <button
              type="button"
              className="button quiet"
              disabled={!!busy}
              onClick={() => sync("disconnect")}
            >
              Disconnect
            </button>
          </div>
        </>
      )}
      {own ? (
        <>
          <h3>{connection ? "Change the model" : "Use your own model"}</h3>
          <p>
            Your key is encrypted in a cookie that ends with this browser
            session. The server opens it only to run the agent and never stores
            it{engine.allows.save && ", unless you choose to save it"}.
          </p>
          <form
            className="engine-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const input = Object.fromEntries(new FormData(form));
              if (busy || !(await sync("connect", input))) return;
              form.querySelector<HTMLInputElement>("[name=key]")!.value = "";
              await sync("probe");
            }}
          >
            <label>
              Provider
              <span className="xe-select-wrap">
                <select
                  name="provider"
                  value={provider}
                  onChange={(e) => {
                    const next = e.target.value as Provider;
                    setProvider(next);
                    setModel(models[next][0]?.id ?? "");
                  }}
                >
                  {providers
                    .filter((p) => p !== "compatible" || custom)
                    .map((p) => (
                      <option key={p} value={p}>
                        {names[p]}
                      </option>
                    ))}
                </select>
                <CaretDown
                  weight="bold"
                  className="xe-select-caret"
                  aria-hidden="true"
                />
              </span>
            </label>
            <label>
              Model
              <input
                name="model"
                list="models"
                maxLength={120}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                spellCheck={false}
                required
              />
              <datalist id="models">
                {models[provider].map((m) => (
                  <option key={m.id} value={m.id} />
                ))}
              </datalist>
            </label>
            {provider === "compatible" && (
              <label className="wide-field">
                Address
                <input
                  name="base"
                  type="url"
                  placeholder="https://models.example.com/v1"
                  maxLength={300}
                  required
                />
              </label>
            )}
            <label className="wide-field">
              Key
              <input
                name="key"
                type="password"
                autoComplete="off"
                minLength={8}
                maxLength={500}
                required
              />
            </label>
            <p className="hint wide-field">
              {known
                ? `$${known.price.input} per million input tokens and $${known.price.output} per million output tokens, checked ${checked}. Long prompts can cost more.`
                : "Xenon has no price for this model, so runs show tokens only. It must pass the test before it can run."}
            </p>
            {engine.allows.save && (
              <label className="check wide-field">
                <input type="checkbox" name="save" />
                Save the encrypted key with this account, so other devices, the
                command line and MCP clients can spend with it
              </label>
            )}
            <button type="submit" className="button primary" disabled={!!busy}>
              {busy === "connect" ? "Saving" : busy === "probe" ? "Testing" : "Save and test"}
            </button>
          </form>
          <p className="hint">
            Each run stops at {limits.requests} requests,{" "}
            {limits.tokens.toLocaleString("en")} tokens, ${limits.cost} or its
            time limit, whichever comes first. One last reply can pass the token or cost
            limit.{!engine.saved && " Commands from the terminal need a saved key."}
          </p>
        </>
      ) : (
        engine.source === "rules" && (
          <>
            <p>
              To turn on the agent and chat, add a Gemini key for the whole
              server, or let people bring their own. Put the settings in{" "}
              <code>.dev.vars</code> (Wrangler) or <code>.env</code> (Docker) and
              restart.
            </p>
            <Code title="One key for the server">{"GEMINI_API_KEY=your-key"}</Code>
            <Code title="Each person brings a key">
              {"XENON_FEATURES=providers\nXENON_SECRET=at-least-32-random-characters"}
            </Code>
          </>
        )
      )}
    </section>
  );
}
