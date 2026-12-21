import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inspect } from "../src/metrics.ts";
test("reported cache is included in input and denied writes block dependents and automatic retry", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "baseline-test-"));
  try {
    const mock = path.join(tmp, "codex");
    fs.writeFileSync(mock, '#!/bin/sh\ncat "$BENCH_FIXTURE"\n', { mode: 0o755 });
    const fixture = path.join(tmp, "fixture");
    fs.writeFileSync(
      fixture,
      [
        {
          type: "item.completed",
          item: { type: "mcp_tool_call", error: { message: "MCP tool call requires approval" } },
        },
        {
          type: "turn.completed",
          usage: { input_tokens: 100, cached_input_tokens: 70, output_tokens: 8 },
        },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    );
    const dir = path.join(tmp, "out"),
      run = () =>
        spawnSync(process.execPath, ["src/cli.ts", "build", dir], {
          env: { ...process.env, PATH: tmp + ":" + process.env.PATH, BENCH_FIXTURE: fixture },
          encoding: "utf8",
        });
    assert.equal(run().status, 1);
    const { screens } = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
    // Screens are auto-discovered from the connected Figma file, so only the first one is attempted.
    const [first, ...rest] = Object.keys(screens);
    assert.equal(rest.length, 0);
    assert.equal(screens[first].status, "awaiting_approval");
    assert.equal(run().status, 1);
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).length, 1);
    assert.deepEqual(inspect(screens[first].log).usage, {
      input_tokens: 100,
      cached_input_tokens: 70,
      output_tokens: 8,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
