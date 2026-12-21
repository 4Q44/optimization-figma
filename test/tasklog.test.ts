import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLogs, summarize, renderDashboard } from "../src/tasklog.ts";

test("task log reads daily jsonl, skips torn lines, and summarizes into a dashboard", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tasklog-"));
  try {
    const u = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 };
    const recs = [
      { ts: "2026-12-20T01:00:00Z", type: "turn", provider: "codex", model: "m", ok: true, usage: u, elapsed_ms: 1000 },
      { ts: "2026-12-20T01:01:00Z", type: "screen", cmd: "build", status: "verified", usage: u, calls: 3, screen: { name: "A<b>" } },
      { ts: "2026-12-20T01:02:00Z", type: "screen", cmd: "build", status: "incomplete", usage: u, error: "x" },
    ];
    fs.mkdirSync(path.join(root, "2026-12-20"));
    fs.writeFileSync(path.join(root, "2026-12-20", "tasks.jsonl"), recs.map((r) => JSON.stringify(r)).join("\n") + '\n{"torn');
    fs.mkdirSync(path.join(root, "2026-12-21"));
    fs.writeFileSync(path.join(root, "2026-12-21", "tasks.jsonl"), JSON.stringify({ ...recs[0], ok: false, usage: null }) + "\n");

    const logs = readLogs(root);
    assert.equal(logs.length, 4);
    const s = summarize(logs);
    assert.deepEqual(s.byDay.map((d) => [d.day, d.tokens, d.failed]), [["2026-12-20", 110, 0], ["2026-12-21", 0, 1]]);
    assert.deepEqual(s.byCmd[0], { key: "build", screens: 2, verified: 1, tokens: 220, perVerified: 220, calls: 3, repairs: 0 });
    const html = renderDashboard(logs);
    assert.match(html, /A&lt;b&gt;/); // escaped
    assert.ok(!html.includes("A<b>"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
