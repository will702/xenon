import type { Sync } from "./lib.ts";
import { Code } from "./parts.tsx";
import { Account } from "./account.tsx";
import { Engine } from "./engine.tsx";
import { Runners } from "./runners.tsx";
import { Engage } from "./engage.tsx";
import { Hooks } from "./hooks.tsx";
import { Integrations } from "./integrations.tsx";
import type { View } from "../../../packages/shared/state.ts";

export function Connect({
  state,
  secret,
  busy,
  sync,
}: {
  state: View;
  secret: string;
  busy: string;
  sync: Sync;
}) {
  return (
    <>
      <div className="page-head">
        <h1>Connect</h1>
        <p>
          Use Xenon from a terminal, a pipeline or a coding agent. A key can
          import, analyze and compare. It cannot decide or close tickets.
        </p>
      </div>
      <section aria-labelledby="key-title">
        <h2 id="key-title">Client key</h2>
        <p>Creating a key replaces the previous one right away.</p>
        {secret ? (
          <Code title="Copy it now. It will not be shown again.">{secret}</Code>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={!!busy}
            onClick={() => sync("key")}
          >
            Create key
          </button>
        )}
      </section>
      <section className="pair">
        <Code title="Command line">
          {`export XENON_URL=${location.origin}
read -rs XENON_KEY && export XENON_KEY
node apps/cli/main.ts login
node apps/cli/main.ts scan --import
node apps/cli/main.ts analyze`}
        </Code>
        <Code title="MCP client">
          {JSON.stringify(
            {
              mcpServers: {
                xenon: {
                  command: "node",
                  args: ["/absolute/path/apps/mcp/main.ts"],
                },
              },
            },
            null,
            2,
          )}
        </Code>
      </section>
      <Account state={state} sync={sync} />
      {state.accounts && <Runners state={state} busy={!!busy} sync={sync} />}
      {state.accounts && <Engage state={state} busy={!!busy} sync={sync} />}
      {state.accounts && <Integrations state={state} sync={sync} />}
      {state.accounts && <Hooks state={state} sync={sync} />}
      <Engine state={state} busy={busy} sync={sync} />
    </>
  );
}
