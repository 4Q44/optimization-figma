import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { refresh, ids, type McpClient } from "../src/opt/manifest.ts";
import { compile, compileGeneric } from "../src/opt/spec.ts";
import { runOptimized } from "../src/opt/run.ts";
import { compareRuns } from "../src/compare.ts";
import { startServer } from "../src/server.ts";
import { getAgentConfig, runAgentTurn } from "../src/agent.ts";

function makePng(width = 348, height = 766): Buffer {
  const buf = Buffer.alloc(32);
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test("manifest refresh reuses cached thumbnails and invalidates only changed screen", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opt-manifest-"));
  try {
    const hashes = new Map(ids.map((id) => [id, "hash-" + id]));
    const screenshotCalls: string[] = [];

    const client: McpClient = {
      async call(name: string, args: any) {
        if (name === "get_node") {
          return {
            node: {
              id: "1:2",
              children: ids.map((id) => ({ id, type: "RECTANGLE", width: 348, height: 766 })),
            },
          };
        }
        if (name === "save_image_fills") {
          return {
            nodes: ids.map((id) => ({
              nodeId: id,
              images: [{ imageHash: hashes.get(id), path: path.join(args.outDir, id + ".png") }],
            })),
          };
        }
        if (name === "save_screenshots") {
          const id = args.nodeIds[0];
          screenshotCalls.push(id);
          fs.mkdirSync(args.outDir, { recursive: true });
          const out = path.join(args.outDir, id.replace(":", "-") + ".png");
          fs.writeFileSync(out, makePng());
          return { saved: [{ nodeId: id, path: out }] };
        }
        throw Error("Unexpected call: " + name);
      },
      close() {},
    };

    // First refresh exports all 4 thumbnails
    const m1 = await refresh({ client, cacheDir: tmp });
    assert.equal(screenshotCalls.length, 4);
    assert.equal(m1.screens.length, 4);

    // Second refresh with unchanged source exports 0 thumbnails
    screenshotCalls.length = 0;
    await refresh({ client, cacheDir: tmp });
    assert.equal(screenshotCalls.length, 0);

    // Changing only screen 1:8 invalidates only 1:8
    hashes.set("1:8", "hash-1:8-v2");
    const m3 = await refresh({ client, cacheDir: tmp });
    assert.deepEqual(screenshotCalls, ["1:8"]);
    assert.equal(m3.screens[0].key, m1.screens[0].key);
    assert.notEqual(m3.screens[1].key, m1.screens[1].key);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("spec compiler validates bounds, colors, assets, strokes, and clones Home for overlays", () => {
  const homeOps = compile(
    {
      layers: [
        ["asset", "buoy-emblem", 142, 40, 64, 64],
        ["box", "Play Button", 40, 520, 268, 52, 26, "#FFFFFF", "#F4A261", 2],
        ["text", "Play", 40, 534, 268, 20, "Bold", "#092F32", "CENTER"],
      ],
    },
    0,
    "Optimize 1 / Home",
    2100,
  );
  assert.equal(homeOps[0].tool, "create_frame");
  assert.equal(homeOps[1].tool, "import_svg");
  assert.equal(homeOps[1].params.parentId, "$0");
  assert.equal(homeOps[2].tool, "create_frame");
  assert.equal(homeOps[2].params.strokeWeight, 2);
  assert.equal(homeOps[2].params.strokes[0].type, "SOLID");
  assert.equal(homeOps[3].tool, "create_text");

  const settingsOps = compile(
    {
      layers: [["text", "Settings", 24, 120, 300, 28, "Bold", "#FFFFFF", "CENTER"]],
    },
    1,
    "Optimize 1 / Settings",
    2100,
    "10:1",
  );
  assert.equal(settingsOps[0].tool, "clone_node");
  assert.equal(settingsOps[0].params.nodeId, "10:1");
  assert.equal(settingsOps[1].tool, "rename_node");
  assert.equal(settingsOps[1].params.nodeId, "$0");
  assert.equal(settingsOps[3].tool, "create_frame");
  assert.equal(settingsOps[3].params.name, "Dim Home");

  assert.throws(() => compile({ layers: [["box", "Out", 300, 0, 100, 40, 8, "#FFFFFF"]] }, 0, "X", 0), /Invalid bounds/);
  assert.throws(() => compile({ layers: [["asset", "does-not-exist", 0, 0, 40, 40]] }, 0, "X", 0), /Unknown asset/);
  assert.throws(() => compile({ layers: [["text", "Hi", 0, 0, 40, 16, "Bold", "red", "LEFT"]] }, 0, "X", 0), /Invalid color/);
});

test("runOptimized is idempotent on existing frames and runs QA repair loop without duplicating frames", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opt-run-"));
  const cacheDir = path.join(tmp, "cache");
  const outDir = path.join(tmp, "out");
  try {
    // Seed fake manifest & thumbnails
    const screens = [
      { name: "Home", id: "1:7", key: "k0", brief: "Home brief" },
      { name: "Settings", id: "1:8", key: "k1", brief: "Settings brief" },
      { name: "Revisit Reward", id: "1:9", key: "k2", brief: "Revisit brief" },
      { name: "Add to Desktop", id: "1:10", key: "k3", brief: "Desktop brief" },
    ].map((s) => {
      const thumb = path.join(cacheDir, s.id.replace(":", "-") + ".png");
      fs.mkdirSync(path.dirname(thumb), { recursive: true });
      fs.writeFileSync(thumb, makePng());
      return { ...s, width: 348, height: 766, thumb };
    });
    fs.writeFileSync(
      path.join(cacheDir, "manifest.json"),
      JSON.stringify({ file: "test-optimize-figma", page: "0:1", section: "1:2", assets: { "bay-board": "h" }, screens }),
    );

    const specs = [
      { layers: [["text", "Copper Cove Level 4 Play Settings Desktop Revisit", 20, 40, 300, 16, "Bold", "#FFFFFF", "CENTER"]] },
      { layers: [["text", "Settings Sound on Vibration on Share Done", 20, 40, 300, 16, "Bold", "#FFFFFF", "CENTER"]] },
      { layers: [["text", "Revisit TikTok +1 Get started Not now", 20, 40, 300, 16, "Bold", "#FFFFFF", "CENTER"]] },
      { layers: [["text", "Add to Desktop home screen +1 Claimed today Not now", 20, 40, 300, 16, "Bold", "#FFFFFF", "CENTER"]] },
    ];

    // In-memory mock Figma document
    let nextId = 100;
    const nodes = new Map<string, any>();
    // Pre-seed Home frame to verify idempotency (no duplicate batch write for Home!)
    nodes.set("50:1", {
      id: "50:1",
      parentId: "0:1",
      name: "Optimize 1 / Home",
      x: 3000,
      y: 2100,
      width: 348,
      height: 766,
      children: [{ x: 20, y: 40, name: "text", characters: specs[0].layers[0][1] }],
    });

    let batchCalls = 0;
    let deleteCalls = 0;
    const client: McpClient = {
      async call(name: string, args: any) {
        if (name === "search_nodes") {
          const found = [...nodes.values()].filter((n) => n.name === args.name && n.parentId === args.root);
          return { nodes: found };
        }
        if (name === "batch") {
          batchCalls++;
          const first = args.ops[0];
          const isNewFrame = first.tool === "clone_node" || (first.tool === "create_frame" && first.params.parentId === "0:1");
          if (!isNewFrame) {
            for (const op of args.ops) {
              const parent = nodes.get(op.params.parentId);
              if (parent) {
                parent.children.push({
                  x: op.params.x,
                  y: op.params.y,
                  name: op.params.name ?? "text",
                  characters: op.params.characters,
                });
              }
            }
            return { results: args.ops.map(() => ({ nodeId: `99:${nextId++}` })) };
          }
          const id = `99:${nextId++}`;
          const isClone = first.tool === "clone_node";
          const title = isClone ? args.ops[1].params.name : first.params.name;
          const x = isClone ? args.ops[2].params.x : first.params.x;
          const y = isClone ? args.ops[2].params.y : first.params.y;
          const children = args.ops
            .slice(isClone ? 4 : 1)
            .map((op: any) => ({
              x: op.params.x,
              y: op.params.y,
              name: op.params.name ?? "text",
              characters: op.params.characters,
            }));
          nodes.set(id, { id, parentId: "0:1", name: title, x, y, width: 348, height: 766, children });
          return { results: [{ nodeId: id }] };
        }
        if (name === "get_node") {
          return { node: nodes.get(args.nodeId) };
        }
        if (name === "delete_nodes") {
          deleteCalls++;
          for (const id of args.nodeIds) nodes.delete(id);
          return { ok: true, affected: args.nodeIds };
        }
        if (name === "save_screenshots") {
          fs.mkdirSync(args.outDir, { recursive: true });
          const out = path.join(args.outDir, args.nodeIds[0].replace(":", "-") + ".png");
          fs.writeFileSync(out, makePng());
          return { saved: [{ nodeId: args.nodeIds[0], path: out }] };
        }
        throw Error("Unexpected MCP call: " + name);
      },
      close() {},
    };

    let settingsQaAttempts = 0;
    const phases: string[] = [];
    const modelFn = (i: number, phase: string) => {
      phases.push(`${i}:${phase}`);
      if (phase === "spec" || phase === "repair") {
        return JSON.stringify(specs[i]);
      }
      if (phase === "qa") {
        if (i === 1 && settingsQaAttempts === 0) {
          settingsQaAttempts++;
          return JSON.stringify({ pass: false, notes: "Button spacing too tight" });
        }
        return JSON.stringify({ pass: true, notes: "Looks clean" });
      }
      throw Error("Unknown phase " + phase);
    };

    const state = await runOptimized(1, {
      outDir,
      cacheDir,
      client,
      modelFn,
      skipRefresh: true,
    });

    // Home reused existing frame 50:1; Settings was built, failed QA once, deleted, repaired, and passed
    assert.equal(state.screens.Home.frame, "50:1");
    assert.equal(state.screens.Settings.repairs, 1);
    assert.equal(deleteCalls, 1);
    // 3 non-Home screens + 1 repair for Settings, each chunked into 2 batch calls (0 for Home!)
    assert.equal(batchCalls, 8);
    assert.equal(nodes.size, 4);
    assert.ok(phases.includes("1:repair"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("compareRuns computes token reduction and 30% target correctly", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opt-cmp-"));
  try {
    const baseDir = path.join(tmp, "base");
    const optDir = path.join(tmp, "opt");
    fs.mkdirSync(baseDir, { recursive: true });
    fs.mkdirSync(optDir, { recursive: true });

    const verifiedState = {
      screens: {
        Home: { status: "verified", elapsed_ms: 10000, calls: 5 },
        Settings: { status: "verified", elapsed_ms: 10000, calls: 5 },
        "Revisit Reward": { status: "verified", elapsed_ms: 10000, calls: 5 },
        "Add to Desktop": { status: "verified", elapsed_ms: 10000, calls: 5 },
      },
    };
    fs.writeFileSync(path.join(baseDir, "state.json"), JSON.stringify(verifiedState));
    fs.writeFileSync(path.join(optDir, "state.json"), JSON.stringify(verifiedState));

    for (let i = 1; i <= 4; i++) {
      fs.writeFileSync(
        path.join(baseDir, `${i}-1000.jsonl`),
        JSON.stringify({ type: "turn.completed", usage: { input_tokens: 200000, cached_input_tokens: 160000, output_tokens: 1000 } }) + "\n",
      );
      fs.writeFileSync(
        path.join(optDir, `${i}-1000-spec.jsonl`),
        JSON.stringify({ type: "turn.completed", usage: { input_tokens: 40000, cached_input_tokens: 20000, output_tokens: 800 } }) + "\n",
      );
    }

    const cmp = compareRuns([baseDir], [optDir]);
    assert.equal(cmp.summary.baseline_median_total, 804000);
    assert.equal(cmp.summary.optimized_median_total, 163200);
    assert.equal(cmp.summary.all_optimized_passed, true);
    assert.equal(cmp.summary.meets_30pct_target, true);
    assert.ok((cmp.summary.total_reduction_pct ?? 0) > 79);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("compileGeneric supports arbitrary frame dimensions and companion server serves health/job", async () => {
  const ops = compileGeneric(
    {
      bg: "#101828",
      layers: [
        ["box", "Card", 24, 40, 342, 180, 16, "#1D2939", "#475467", 1],
        ["text", "Xin chào", 40, 64, 310, 24, "Bold", "#FFFFFF", "LEFT"],
      ],
    },
    { parentId: "0:1", title: "AI / Login", x: 500, y: 100, width: 390, height: 844 },
  );
  assert.equal(ops[0].tool, "create_frame");
  assert.equal(ops[0].params.width, 390);
  assert.equal(ops[0].params.height, 844);
  assert.equal(ops[1].params.strokeWeight, 1);
  assert.equal(ops[2].params.characters, "Xin chào");

  const port = 3956;
  const server = await startServer(port);
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.busy, false);

    const job = await (await fetch(`http://127.0.0.1:${port}/job`)).json();
    assert.equal(job.status, "idle");

    const bad = await fetch(`http://127.0.0.1:${port}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "selection", selection: [] }),
    });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});

test("multi-agent runner supports custom provider and configurable models", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opt-agent-"));
  try {
    const cfg = getAgentConfig();
    assert.equal(cfg.provider, "codex");

    const res = runAgentTurn({
      dir: tmp,
      filePrefix: "1",
      tag: "spec",
      prompt: "hello",
      images: ["/tmp/sample.png"],
      config: {
        provider: "custom",
        model: "any-model",
        effort: "",
        customCmd: 'printf \'{"layers":[]}\' > "$AGENT_OUT_FILE"',
      },
    });
    assert.equal(res.text, '{"layers":[]}');
    assert.ok(fs.existsSync(res.logFile));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
