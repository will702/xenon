import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { openMcp, type McpServer, type McpSession } from "../packages/runner/mcp.ts";

const fixture = [process.execPath, "tests/mcp-fixture.ts"];
const live = new Set<McpSession>();

async function withSession<T>(
  o: Partial<Omit<McpServer, "name" | "command">>,
  run: (s: McpSession) => Promise<T>,
): Promise<T> {
  const s = await openMcp({ name: "fx", command: fixture, allow: () => true, ...o });
  live.add(s);
  try {
    return await run(s);
  } finally {
    live.delete(s);
    await s.close();
  }
}

/** pgrep prints the survivors, or fails when every fixture has ended. */
const leftRunning = () => {
  try {
    return execFileSync("pgrep", ["-f", "tests/mcp-fixture.ts"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

afterAll(async () => {
  for (const s of [...live]) await s.close().catch(() => {});
  live.clear();
});

describe("the MCP client", { timeout: 30_000 }, () => {
  it("offers the server's tools under prefixed names", async () => {
    await withSession({}, async (s) => {
      expect(s.tools.map((t) => t.name).sort()).toEqual([
        "fx__big",
        "fx__die",
        "fx__echo",
        "fx__image",
        "fx__slow",
      ]);
    });
  });

  it("keeps the descriptions and the parameter schemas", async () => {
    await withSession({}, async (s) => {
      const echo = s.tools.find((t) => t.name === "fx__echo");
      expect(echo?.description).toBe("Sends the text back.");
      expect(echo?.parameters).toMatchObject({
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      });
      const slow = s.tools.find((t) => t.name === "fx__slow");
      expect(slow?.description).toBe("Waits that long before answering.");
    });
  });

  it("hides tools the policy refuses, and refuses to call them", async () => {
    await withSession({ allow: (t) => t === "echo" }, async (s) => {
      expect(s.tools.map((t) => t.name)).toEqual(["fx__echo"]);
      expect(await s.call("fx__big", {})).toEqual({ error: "not allowed: fx__big" });
    });
  });

  it("round-trips a call", async () => {
    await withSession({}, async (s) => {
      expect(await s.call("fx__echo", { text: "hello from the fixture" })).toBe("hello from the fixture");
    });
  });

  it("keeps the start and the end of a long answer", async () => {
    await withSession({ max: 4000 }, async (s) => {
      const out = (await s.call("fx__big", {})) as string;
      expect(out.startsWith("row 0 ")).toBe(true);
      expect(out.endsWith("yaz ")).toBe(true);
      expect(out).toContain("characters left out");
      expect(out.length).toBeLessThan(4100);
    });
  });

  it("gives up in time and still works afterwards", async () => {
    await withSession({ ms: 500 }, async (s) => {
      expect(await s.call("fx__slow", { ms: 5000 })).toEqual({ error: "fx did not answer in time." });
      expect(await s.call("fx__echo", { text: "still here" })).toBe("still here");
    });
  });

  it("returns an error when the server dies instead of throwing", async () => {
    await withSession({}, async (s) => {
      expect(await s.call("fx__die", {})).toEqual({ error: "fx failed." });
    });
  });

  it("describes pictures instead of carrying them", async () => {
    await withSession({}, async (s) => {
      const out = (await s.call("fx__image", {})) as {
        answer: string;
        media: { type: string; mime: string; bytes: number }[];
      };
      expect(out.answer).toBe("A tiny picture.");
      expect(out.media).toEqual([{ type: "image", mime: "image/png", bytes: expect.any(Number) }]);
      expect(out.media[0].bytes).toBeGreaterThan(0);
      expect(JSON.stringify(out)).not.toContain("iVBOR");
    });
  });

  it("gives a picture to `keep` whole, and says in the answer where it was kept", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const kept: { mime: string; bytes: Buffer }[] = [];
    const s = await openMcp({ name: "fx", command: fixture, allow: (t) => t === "image" }, { keep: (mime, bytes) => (kept.push({ mime, bytes }), "evidence/1.png") });
    live.add(s);
    try {
      const out = (await s.call("fx__image", {})) as { answer: unknown; media: { kept: string }[] };
      // The bytes as the server sent them, not a copy cut to size, and the words that came with them.
      expect(kept).toEqual([{ mime: "image/png", bytes: Buffer.from(png, "base64") }]);
      expect(out.media).toEqual([{ type: "image", mime: "image/png", bytes: 70, kept: "evidence/1.png" }]);
      expect(out.answer).toBe("A tiny picture.");
    } finally {
      live.delete(s);
      await s.close();
    }
  });

  it("ends the server process on close", async () => {
    const s = await openMcp({ name: "fx", command: fixture, allow: () => true });
    live.add(s);
    await s.close();
    live.delete(s);
    expect(leftRunning()).toBe("");
  });

  it("refuses a bad server name without starting anything", async () => {
    await expect(openMcp({ name: "Bad_Name", command: fixture, allow: () => true })).rejects.toThrow(
      /not a valid MCP server name/,
    );
    expect(leftRunning()).toBe("");
  });

  it("reports a server that does not start, without leaking why", async () => {
    await expect(openMcp({ name: "gone", command: ["/no/such/xenon-mcp"], allow: () => true })).rejects.toThrow(
      /^gone did not start\.$/,
    );
    expect(leftRunning()).toBe("");
  });

  it("leaves no fixture process behind", () => {
    expect(leftRunning()).toBe("");
  });
});
