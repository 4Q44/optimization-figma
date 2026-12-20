import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { connect } from "./mcp.ts";
import { refresh, cache, save, hash, type McpClient } from "./manifest.ts";
import { compile, grammar } from "./spec.ts";
import { inspect } from "../metrics.ts";
import { resolveCodexBin } from "../codex.ts";

export const requiredCopy = [
  ["copper cove", "level 4", "play", "settings", "desktop", "revisit"],
  ["settings", "sound on", "vibration on", "share", "done"],
  ["revisit", "tiktok", "+1", "get started", "not now"],
  ["add to desktop", "home screen", "+1", "claimed today", "not now"],
];

export type ModelRunner = (
  index: number,
  phase: string,
  prompt: string,
  images: string[],
) => string;

export interface RunOptimizedOptions {
  outDir?: string;
  cacheDir?: string;
  assetsDir?: string;
  inventoryFile?: string;
  client?: McpClient;
  modelFn?: ModelRunner;
  maxRepairs?: number;
  skipRefresh?: boolean;
  resume?: boolean;
}

export function extractJson(raw: string): any {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw Error("Model did not return valid JSON: " + cleaned.slice(0, 200));
  }
}

export function isValidPng(file: string | undefined, width = 348, height = 766): boolean {
  if (!file || !fs.existsSync(file)) return false;
  const header = fs.readFileSync(file).subarray(0, 24);
  return (
    header.length === 24 &&
    header.toString("hex", 0, 8) === "89504e470d0a1a0a" &&
    header.readUInt32BE(16) === width &&
    header.readUInt32BE(20) === height
  );
}

function defaultModelRunner(dir: string): ModelRunner {
  const codexBin = resolveCodexBin();
  return (i, phase, prompt, images) => {
    const base = path.join(dir, `${i + 1}-${Date.now()}-${phase}`);
    const fd = fs.openSync(base + ".jsonl", "wx");
    const err = fs.openSync(base + ".stderr", "wx");
    try {
      const args = [
        "exec",
        "--no-subagents",
        "--approve-for-me",
        "--skip-git-repo-check",
        "-m",
        "gpt-6.2-astra",
        "-c",
        'model_reasoning_effort="medium"',
        "-c",
        "mcp_servers.figwright.enabled=false",
        "--json",
      ];
      for (const img of images) {
        args.push("-i", img);
      }
      args.push("-o", base + ".txt", prompt);
      const res = spawnSync(codexBin, args, { stdio: ["ignore", fd, err] });
      const rep = inspect(base + ".jsonl");
      if (res.status !== 0 || !rep.usage) {
        const failLine = fs
          .readFileSync(base + ".jsonl", "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null;
            }
          })
          .find((e) => e?.type === "turn.failed" || e?.type === "error");
        const reason = failLine?.error?.message || failLine?.message || `exit ${res.status}`;
        throw Error(`Incomplete model turn ${path.basename(base)}: ${reason}`);
      }
      return fs.readFileSync(base + ".txt", "utf8");
    } finally {
      fs.closeSync(fd);
      fs.closeSync(err);
    }
  };
}

function verifyNodeMatchesSpec(
  node: any,
  spec: any,
  title: string,
  expectedX: number,
  expectedY: number,
): string | null {
  if (
    !node ||
    node.name !== title ||
    Math.abs(node.width - 348) > 0.5 ||
    Math.abs(node.height - 766) > 0.5 ||
    Math.abs(node.x - expectedX) > 0.5 ||
    Math.abs(node.y - expectedY) > 0.5
  ) {
    return "Frame geometry mismatch";
  }
  const children = node.children ?? [];
  if (children.length < spec.layers.length) {
    return "Layer count mismatch";
  }
  const foreground = children.slice(-spec.layers.length);
  for (const [j, l] of spec.layers.entries()) {
    const n = foreground[j];
    if (
      !n ||
      Math.abs(n.x - l[2]) > 0.5 ||
      Math.abs(n.y - l[3]) > 0.5 ||
      (l[0] === "text" ? n.characters !== l[1] : n.name !== l[1])
    ) {
      return "Layer mismatch " + JSON.stringify([l, n?.name, n?.characters]);
    }
  }
  return null;
}

export async function runOptimized(round = 1, opts: RunOptimizedOptions = {}) {
  if (!Number.isInteger(round) || round < 1 || round > 20) {
    throw Error("Invalid round");
  }
  const dir = path.resolve(opts.outDir ?? `runs/optimized-${round}`);
  const cacheDir = opts.cacheDir ?? cache;
  const assetsDir = opts.assetsDir ?? "benchmark/assets";
  const inventoryFile = opts.inventoryFile ?? "benchmark/inventory.txt";
  const maxRepairs = opts.maxRepairs ?? 2;

  fs.mkdirSync(dir, { recursive: true });
  const read = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));
  const lock = path.join(dir, ".lock");
  fs.closeSync(fs.openSync(lock, "wx"));

  const stateFile = path.join(dir, "state.json");
  const state = fs.existsSync(stateFile) ? read(stateFile) : { screens: {} };
  const model = opts.modelFn ?? defaultModelRunner(dir);

  try {
    const ownsClient = !opts.client;
    const m = opts.client ?? (await connect());
    let calls = 0;
    const call = async (name: string, params: object) => {
      calls++;
      return m.call(name, params);
    };

    try {
      const manifest = opts.skipRefresh
        ? read(path.join(cacheDir, "manifest.json"))
        : await refresh({ client: m, cacheDir, assetsDir, inventoryFile });

      for (const [i, s] of manifest.screens.entries()) {
        const start = Date.now();
        const initialCalls = calls;
        const title = `Optimize ${round} / ${s.name}`;
        const expectedX = 3000 + 420 * i;
        const expectedY = 2100 + (round - 1) * 2000;
        const specFile = path.join(dir, `${i + 1}.spec.json`);
        const key = hash(JSON.stringify([s.key, s.brief, manifest.assets, grammar]));
        const previous = state.screens[s.name];

        if (previous && previous.key !== key) {
          throw Error("Source changed; use a clean run");
        }
        if (previous?.status === "verified") {
          continue;
        }
        if (previous && !opts.resume && previous.status !== "started") {
          throw Error(`Run paused on ${s.name}: ${previous.status}; pass --resume to continue`);
        }

        const entry = (state.screens[s.name] = previous || {
          key,
          status: "started",
          title,
          model: "gpt-6.2-astra",
          effort: "medium",
          repairs: 0,
        });
        save(stateFile, state);

        // Read destination before any write to prevent duplicate frames
        const matches = (
          await call("search_nodes", { root: "0:1", name: title, type: "FRAME" })
        ).nodes.filter((n: any) => n.name === title && n.parentId === "0:1");
        if (matches.length > 1) throw Error("Ambiguous destination " + title);
        let frame: string | undefined = matches[0]?.id;
        if (previous?.frame && frame && previous.frame !== frame) {
          throw Error("Existing frame mismatch");
        }

        const need = requiredCopy[i];
        const basePrompt =
          grammar +
          `\nScreen ${s.name}. Source flow: ${s.brief}. ` +
          "Use original Copper Cove theme (never reproduce game logo). " +
          `Required visible text substrings: ${need.join(", ")}. ` +
          `Available SVG asset names: ${Object.keys(manifest.assets).join(", ")}. ` +
          "Board aspect 1.6; buoy emblem and shortcuts square. " +
          "Home: use board, emblem and all three shortcut assets. " +
          "For outlined buttons use box with strokeHex. No tools. Write complete JSON only.";

        const validateSpec = (candidate: any) => {
          const compiled = compile(
            candidate,
            i,
            title,
            expectedY,
            state.screens.Home?.frame,
            assetsDir,
          );
          const words = candidate.layers
            .filter((l: any) => l[0] === "text")
            .map((l: any) => l[1])
            .join(" ")
            .toLowerCase();
          const missing = need.filter((n) => !words.includes(n));
          if (missing.length) {
            throw Error("Missing required copy: " + missing.join(", "));
          }
          return compiled;
        };

        let spec = fs.existsSync(specFile) ? read(specFile) : null;
        let ops: any[] | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (!spec) {
            const extra = entry.error ? `\nCorrect previous issue: ${entry.error}` : "";
            spec = extractJson(model(i, "spec", basePrompt + extra, [s.thumb]));
          }
          try {
            ops = validateSpec(spec);
            delete entry.error;
            break;
          } catch (e) {
            entry.error = String(e);
            spec = null;
            if (attempt === 2) throw e;
          }
        }
        save(specFile, spec);

        const writeOrVerifyFrame = async (currentSpec: any, currentOps: any[]) => {
          if (frame) {
            const { node } = await call("get_node", { nodeId: frame });
            const mismatch = verifyNodeMatchesSpec(node, currentSpec, title, expectedX, expectedY);
            if (!mismatch) {
              entry.frame = frame;
              save(stateFile, state);
              return frame;
            }
            // Stale or partial frame from an interrupted write: delete and recreate cleanly
            await call("delete_nodes", { nodeIds: [frame] });
            frame = undefined;
          }
          const firstChunkSize = Math.min(currentOps.length, i ? 4 : 3);
          const ans = await call("batch", { ops: currentOps.slice(0, firstChunkSize) });
          frame = ans.results[0].nodeId;
          entry.frame = frame;
          save(stateFile, state);

          for (let offset = firstChunkSize; offset < currentOps.length; offset += 3) {
            const chunk = currentOps.slice(offset, offset + 3).map((op) => ({
              ...op,
              params: Object.fromEntries(
                Object.entries(op.params).map(([k, v]) => [k, v === "$0" ? frame : v]),
              ),
            }));
            await call("batch", { ops: chunk });
          }

          const { node } = await call("get_node", { nodeId: frame! });
          const mismatch = verifyNodeMatchesSpec(node, currentSpec, title, expectedX, expectedY);
          if (mismatch) throw Error(mismatch);
          return frame!;
        };

        await writeOrVerifyFrame(spec, ops!);

        for (let repairAttempt = 0; ; repairAttempt++) {
          const png = (
            await call("save_screenshots", {
              nodeIds: [frame!],
              format: "PNG",
              outDir: path.join(dir, "screenshots"),
            })
          ).saved[0]?.path;

          if (!isValidPng(png, 348, 766)) throw Error("Bad screenshot");
          const digest = hash(fs.readFileSync(png));

          if (entry.digest !== digest || entry.status !== "verified") {
            const qaPrompt =
              `Inspect this actual Figma export (348x766), ${s.name}. ` +
              `Check readability, clipping, overlap, CTA clarity, and this flow: ${s.brief}. ` +
              "Original Copper Cove branding expected. Dimmed Home behind overlay is intentional. " +
              'Reply ONLY JSON {"pass":true,"notes":"brief observation"} or {"pass":false,"notes":"specific visual defects to fix"}. No tools.';
            entry.qa = extractJson(model(i, "qa", qaPrompt, [png]));
          }

          if (entry.qa?.pass === true) {
            Object.assign(entry, {
              png,
              digest,
              status: "verified",
              elapsed_ms: (entry.elapsed_ms || 0) + Date.now() - start,
              calls: (entry.calls || 0) + calls - initialCalls,
            });
            save(stateFile, state);
            console.log(s.name, frame, entry.status, entry.qa.notes);
            break;
          }

          if (repairAttempt >= maxRepairs) {
            Object.assign(entry, {
              png,
              digest,
              status: "needs_repair",
              elapsed_ms: (entry.elapsed_ms || 0) + Date.now() - start,
              calls: (entry.calls || 0) + calls - initialCalls,
            });
            save(stateFile, state);
            console.log(s.name, frame, entry.status, entry.qa?.notes);
            throw Error("Visual review requires correction: " + (entry.qa?.notes ?? "unknown"));
          }

          // Repair loop: send QA feedback + current spec + rendered screenshot to model
          entry.repairs = (entry.repairs || 0) + 1;
          const repairPrompt =
            basePrompt +
            `\nPrevious render failed visual QA: ${entry.qa?.notes ?? "unspecified defect"}` +
            `\nPrevious JSON spec:\n${JSON.stringify(spec)}` +
            "\nFix all visual defects while preserving all required copy and bounds. Return ONLY the complete updated JSON.";

          let repairedSpec: any = null;
          let repairedOps: any[] | null = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            const extra = entry.error ? `\nValidation error: ${entry.error}` : "";
            repairedSpec = extractJson(model(i, "repair", repairPrompt + extra, [png, s.thumb]));
            try {
              repairedOps = validateSpec(repairedSpec);
              delete entry.error;
              break;
            } catch (e) {
              entry.error = String(e);
              repairedSpec = null;
              if (attempt === 1) throw e;
            }
          }

          spec = repairedSpec;
          ops = repairedOps!;
          save(specFile, spec);

          // Delete old frame and recreate with repaired spec
          await call("delete_nodes", { nodeIds: [frame!] });
          frame = undefined;
          await writeOrVerifyFrame(spec, ops);
        }
      }
      return state;
    } finally {
      if (ownsClient) m.close();
    }
  } finally {
    if (fs.existsSync(lock)) fs.unlinkSync(lock);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const [cmd = "build", roundArg = "1", flag] = process.argv.slice(2);
  if (cmd === "inspect") {
    console.log(JSON.stringify(await refresh(), null, 2));
  } else if (cmd === "build") {
    await runOptimized(Number(roundArg), { resume: flag === "--resume" });
  } else {
    throw Error("Use inspect or build [round] [--resume]");
  }
}
