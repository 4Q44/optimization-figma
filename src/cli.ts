import fs from "node:fs";
import path from "node:path";
import { inspect } from "./metrics.ts";
import { getAgentConfig, runAgentTurn } from "./agent.ts";
import { logEvent, writeDashboard } from "./tasklog.ts";
import { refresh } from "./opt/manifest.ts";
import { runOptimized, isValidPng } from "./opt/run.ts";
import { connectAny } from "./opt/mcp.ts";
import { compileGeneric } from "./opt/spec.ts";
import { compareRuns } from "./compare.ts";
import { startServer } from "./server.ts";
const [cmd, dir = "runs/baseline", flag] = process.argv.slice(2);
process.env.TASKLOG_CMD = cmd;
const cmdStart = Date.now();
if (cmd !== "dashboard" && cmd !== "report")
  process.on("exit", (code) =>
    logEvent("command", {
      cmd,
      args: process.argv.slice(3),
      status: code ? "failed" : "ok",
      exit_code: code,
      elapsed_ms: Date.now() - cmdStart,
      provider: getAgentConfig().provider,
      node: process.version,
    }),
  );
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
  // Baseline: the agent (any provider, see AGENT_PROVIDER) rebuilds each discovered screen via Figwright MCP.
  const arg = (n: string) => {
    const i = process.argv.indexOf("--" + n);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const manifest = await refresh({ scope: arg("scope"), size: arg("size") });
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
    const cfg = getAgentConfig();
    for (const [i, s] of manifest.screens.entries()) {
      const prev = state.screens[s.name];
      if (prev?.status === "verified") continue;
      if (prev && flag !== "--resume")
        throw Error("Run paused: " + prev.status + "; review state before --resume");
      const prompt = `Rebuild ONLY the screen "${s.name}" (node ${s.id}, ${s.width}x${s.height}) of Figma file "${manifest.file}" as editable layers via Figwright MCP, matching the attached reference image${s.brief ? ` (flow: ${s.brief})` : ""}. Perform the work yourself now. Create a new frame named "Baseline / ${s.name}" at x=${5000 + (s.width + 60) * i} y=0 with size ${s.width}x${s.height}; check for an existing one first and resume it instead of duplicating. Do not edit the source node or other screens. Use Figwright tools directly. If approval is blocked stop immediately without another write. Save a PNG with save_screenshots to ${path.resolve(dir, "screenshots")}, inspect rendering, fix if necessary. Only on success end with FRAME_ID=<id>.`;
      const entry: any = {
        status: "running",
        started: new Date().toISOString(),
        provider: cfg.provider,
        model: cfg.model || "default",
        effort: cfg.effort || "default",
      };
      state.screens[s.name] = entry;
      save();
      const start = Date.now();
      let text = "",
        log: string | undefined,
        error: string | undefined;
      try {
        const r = runAgentTurn({
          dir,
          filePrefix: String(i + 1),
          tag: "baseline",
          prompt,
          images: [s.thumb],
          disableFigwrightMcp: false,
        });
        text = r.text;
        log = r.logFile;
      } catch (e) {
        error = String(e);
        log = fs.readdirSync(dir).filter((f) => f.startsWith(i + 1 + "-") && f.endsWith(".jsonl")).map((f) => path.join(dir, f)).at(-1);
      }
      const report = log ? inspect(log) : ({} as any);
      const frame = text.match(/FRAME_ID=(\d+:\d+)/)?.[1];
      const png = frame && path.join(dir, "screenshots", frame.replace(":", "-") + ".png");
      const validImage = !!png && isValidPng(png, Math.round(s.width), Math.round(s.height));
      const status = report.denied
        ? "awaiting_approval"
        : !error && frame && validImage
          ? "verified"
          : "incomplete";
      Object.assign(entry, { status, frame, png, error, log, elapsed_ms: Date.now() - start, ...report });
      save();
      logEvent("screen", {
        cmd: "build",
        out: dir,
        file: manifest.file,
        page: manifest.page,
        scope: arg("scope"),
        screen: { name: s.name, id: s.id, width: s.width, height: s.height, brief: s.brief },
        provider: entry.provider,
        model: entry.model,
        effort: entry.effort,
        status,
        error,
        elapsed_ms: entry.elapsed_ms,
        usage: report.usage,
        calls: report.calls,
        denied: report.denied,
        frame,
        png,
        log,
      });
      console.log(s.name, status, frame);
      if (status !== "verified") {
        process.exitCode = 1;
        break;
      }
    }
  } finally {
    fs.unlinkSync(lock);
  }
} else if (cmd === "inspect") {
  const arg = (n: string) => {
    const i = process.argv.indexOf("--" + n);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const m = await refresh({ scope: arg("scope"), size: arg("size") });
  console.log(JSON.stringify(m.screens.map((s: any) => [s.id, s.name, s.brief]), null, 1));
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
} else if (cmd === "dashboard") {
  const days = Number(process.argv[3] || "30");
  console.log(writeDashboard(undefined, days));
} else throw Error("Use dashboard, build, opt-build, inspect, apply, compare, serve, report, or replay.");
