import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inspect } from "./metrics.ts";
import { resolveCodexBin } from "./codex.ts";
import { refresh } from "./opt/manifest.ts";
import { runOptimized } from "./opt/run.ts";
import { connectAny } from "./opt/mcp.ts";
import { compileGeneric } from "./opt/spec.ts";
import { compareRuns } from "./compare.ts";
import { startServer } from "./server.ts";
const [cmd, dir = "runs/baseline", flag] = process.argv.slice(2);
const screens = ["Home", "Settings", "Revisit Reward", "Add to Desktop"];
if (cmd === "report" || cmd === "replay") {
  const reports = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort((a, b) => fs.statSync(path.join(dir, a)).mtimeMs - fs.statSync(path.join(dir, b)).mtimeMs)
    .map((f) => inspect(path.join(dir, f)));
  if (cmd === "replay") {
    for (const r of reports) {
      console.log(r.file, r.denied ? "awaiting_approval" : r.usage ? "complete" : "missing_usage");
      if (r.denied) break;
    }
  } else
    console.log(
      JSON.stringify(
        {
          reports,
          total: reports.reduce(
            (n, r) => n + (r.usage ? r.usage.input_tokens + r.usage.output_tokens : 0),
            0,
          ),
        },
        null,
        2,
      ),
    );
} else if (cmd === "build") {
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, ".lock");
  fs.closeSync(fs.openSync(lock, "wx"));
  try {
    const stateFile = path.join(dir, "state.json"),
      state = fs.existsSync(stateFile)
        ? JSON.parse(fs.readFileSync(stateFile, "utf8"))
        : { screens: {} };
    const save = () => {
      fs.writeFileSync(stateFile + ".tmp", JSON.stringify(state, null, 2));
      fs.renameSync(stateFile + ".tmp", stateFile);
    };
    for (const [i, screen] of screens.entries()) {
      const prev = state.screens[screen];
      if (prev?.status === "verified") continue;
      if (prev && flag !== "--resume")
        throw Error("Run paused: " + prev.status + "; review state before --resume");
      const prefix = path.resolve(dir, i + 1 + "-" + Date.now()),
        log = prefix + ".jsonl",
        result = prefix + ".txt";
      const prompt = `Build and visually verify ONLY ${screen} in Figma file test-optimize-figma Page 1 via Figwright MCP, as the current executor. This CLI has already selected the benchmark model and reasoning effort. Perform the work yourself now. User authorizes writing four new screens here. Read benchmark/inventory.txt and benchmark/assets/*.svg. Copper Cove original teal/coral/gold. Match content and states in inventory. Use editable layers and original SVG assets. Find or resume frame "Baseline / ${screen}", create at x=${3000 + 420 * i} y=1000 size 348x766; check existing first. First write for Home should be batch creating real Home frame. For overlays duplicate completed Home ${state.screens.Home?.frame ?? ""} as backdrop or reuse its visual layers. Do not edit source or previous screens. Use Figwright tools directly. If approval is blocked stop immediately without another write. Save PNG using save_screenshots to ${path.resolve(dir, "screenshots")}, inspect rendering, fix if necessary. Only on success end with FRAME_ID=<id>.`;
      const entry = {
        status: "running",
        log,
        started: new Date().toISOString(),
        model: "gpt-6.2-astra",
        effort: "medium",
      };
      state.screens[screen] = entry;
      save();
      const fd = fs.openSync(log, "wx"),
        err = fs.openSync(prefix + ".stderr", "wx"),
        start = Date.now();
      let res;
      try {
        res = spawnSync(
          resolveCodexBin(),
          [
            "exec",
            "--no-subagents",
            "--approve-for-me",
            "--skip-git-repo-check",
            "-m",
            entry.model,
            "-c",
            'model_reasoning_effort="medium"',
            "--json",
            "-o",
            result,
            prompt,
          ],
          { stdio: ["ignore", fd, err] },
        );
      } finally {
        fs.closeSync(fd);
        fs.closeSync(err);
      }
      const report = inspect(log),
        frame = fs.existsSync(result)
          ? fs.readFileSync(result, "utf8").match(/FRAME_ID=(\d+:\d+)/)?.[1]
          : undefined;
      const png = frame && path.join(dir, "screenshots", frame.replace(":", "-") + ".png");
      const header = png && fs.existsSync(png) ? fs.readFileSync(png).subarray(0, 24) : null;
      const validImage =
        header?.length === 24 &&
        header.toString("hex", 0, 8) === "89504e470d0a1a0a" &&
        header.readUInt32BE(16) === 348 &&
        header.readUInt32BE(20) === 766;
      const status = report.denied
        ? "awaiting_approval"
        : res.status === 0 && report.usage && validImage
          ? "verified"
          : "incomplete";
      Object.assign(entry, { status, frame, png, elapsed_ms: Date.now() - start, ...report });
      save();
      console.log(screen, status, frame);
      if (status !== "verified") {
        process.exitCode = 1;
        break;
      }
    }
  } finally {
    fs.unlinkSync(lock);
  }
} else if (cmd === "inspect") {
  console.log(JSON.stringify(await refresh(), null, 2));
} else if (cmd === "opt-build") {
  const round = Number(process.argv[3] || "1");
  const resume = process.argv.includes("--resume");
  await runOptimized(round, { resume });
} else if (cmd === "compare") {
  const baseArg = process.argv[3] || "runs/baseline";
  const optArg = process.argv[4] || "runs/optimized-1";
  const result = compareRuns(baseArg.split(","), optArg.split(","));
  console.log(JSON.stringify(result, null, 2));
} else if (cmd === "serve") {
  const port = Number(process.argv[3] || "3056");
  await startServer(port);
} else if (cmd === "apply") {
  const specFile = process.argv[3];
  if (!specFile) throw Error("Usage: node src/cli.ts apply <spec.json> [--title Name] [--x 0] [--y 0] [--width 348] [--height 766] [--parent 0:1]");
  const getArg = (name: string, fallback: string) => {
    const idx = process.argv.indexOf("--" + name);
    return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
  };
  const spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
  const width = Number(getArg("width", "348"));
  const height = Number(getArg("height", "766"));
  const x = Number(getArg("x", "0"));
  const y = Number(getArg("y", "0"));
  const title = getArg("title", path.basename(specFile, ".json"));
  const outDir = path.resolve(getArg("out", "runs/apply-screenshots"));
  const client = await connectAny();
  try {
    const parentId = getArg("parent", client.file.currentPage?.id || "0:1");
    const ops = compileGeneric(spec, { parentId, title, x, y, width, height });
    const firstSize = Math.min(ops.length, 3);
    const ans = await client.call("batch", { ops: ops.slice(0, firstSize) });
    const frameId: string = ans.results[0].nodeId;
    for (let offset = firstSize; offset < ops.length; offset += 3) {
      const chunk = ops.slice(offset, offset + 3).map((op) => ({
        ...op,
        params: Object.fromEntries(
          Object.entries(op.params).map(([k, v]) => [k, v === "$0" ? frameId : v]),
        ),
      }));
      await client.call("batch", { ops: chunk });
    }
    fs.mkdirSync(outDir, { recursive: true });
    const shot = await client.call("save_screenshots", { nodeIds: [frameId], format: "PNG", outDir });
    console.log(JSON.stringify({ ok: true, frameId, layers: spec.layers.length, png: shot.saved?.[0]?.path }, null, 2));
  } finally {
    client.close();
  }
} else throw Error("Use build, opt-build, inspect, apply, compare, serve, report, or replay.");
