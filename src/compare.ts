import fs from "node:fs";
import path from "node:path";
import { inspect } from "./metrics.ts";
import { names } from "./opt/manifest.ts";

export interface ScreenSummary {
  screen: string;
  status: string;
  turns: number;
  missing_usage: number;
  input_tokens: number;
  cached_input_tokens: number;
  new_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  mcp_calls: number;
  elapsed_ms: number;
  frame?: string;
  png?: string;
}

export interface RunSummary {
  dir: string;
  screens: ScreenSummary[];
  passed_screens: number;
  turns: number;
  missing_usage: number;
  input_tokens: number;
  cached_input_tokens: number;
  new_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  mcp_calls: number;
  elapsed_ms: number;
  tokens_per_passed_screen: number | null;
  cached_ratio: number | null;
}

export function summarizeRun(dir: string): RunSummary {
  const statePath = path.join(dir, "state.json");
  const state = fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, "utf8"))
    : { screens: {} };
  const logs = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".jsonl"))
        .sort()
    : [];

  const screens: ScreenSummary[] = names.map((screen, i) => {
    const entry = state.screens?.[screen];
    const reports = logs
      .filter((f) => f.startsWith(`${i + 1}-`))
      .map((f) => inspect(path.join(dir, f)));

    const input_tokens = reports.reduce((n, r) => n + (r.usage?.input_tokens ?? 0), 0);
    const cached_input_tokens = reports.reduce(
      (n, r) => n + (r.usage?.cached_input_tokens ?? 0),
      0,
    );
    const output_tokens = reports.reduce((n, r) => n + (r.usage?.output_tokens ?? 0), 0);
    const mcpCallsFromLogs = reports.reduce((n, r) => n + r.calls, 0);
    const mcp_calls = typeof entry?.calls === "number" ? Math.max(entry.calls, mcpCallsFromLogs) : mcpCallsFromLogs;

    return {
      screen,
      status: entry?.status ?? "not_run",
      turns: reports.length,
      missing_usage: reports.filter((r) => !r.usage).length,
      input_tokens,
      cached_input_tokens,
      new_input_tokens: input_tokens - cached_input_tokens,
      output_tokens,
      total_tokens: input_tokens + output_tokens,
      mcp_calls,
      elapsed_ms: entry?.elapsed_ms ?? 0,
      frame: entry?.frame,
      png: entry?.png,
    };
  });

  const passed_screens = screens.filter((s) => s.status === "verified").length;
  const input_tokens = screens.reduce((n, s) => n + s.input_tokens, 0);
  const cached_input_tokens = screens.reduce((n, s) => n + s.cached_input_tokens, 0);
  const output_tokens = screens.reduce((n, s) => n + s.output_tokens, 0);
  const total_tokens = input_tokens + output_tokens;

  return {
    dir,
    screens,
    passed_screens,
    turns: screens.reduce((n, s) => n + s.turns, 0),
    missing_usage: screens.reduce((n, s) => n + s.missing_usage, 0),
    input_tokens,
    cached_input_tokens,
    new_input_tokens: input_tokens - cached_input_tokens,
    output_tokens,
    total_tokens,
    mcp_calls: screens.reduce((n, s) => n + s.mcp_calls, 0),
    elapsed_ms: screens.reduce((n, s) => n + s.elapsed_ms, 0),
    tokens_per_passed_screen: passed_screens > 0 ? total_tokens / passed_screens : null,
    cached_ratio: input_tokens > 0 ? cached_input_tokens / input_tokens : null,
  };
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function compareRuns(baselineDirs: string[], optimizedDirs: string[]) {
  const baseline = baselineDirs.map(summarizeRun);
  const optimized = optimizedDirs.map(summarizeRun);

  const medBaseTotal = median(baseline.map((r) => r.total_tokens));
  const medOptTotal = median(optimized.map((r) => r.total_tokens));
  const medBaseNew = median(baseline.map((r) => r.new_input_tokens));
  const medOptNew = median(optimized.map((r) => r.new_input_tokens));

  const reductionPct =
    medBaseTotal && medOptTotal !== null
      ? Number((((medBaseTotal - medOptTotal) / medBaseTotal) * 100).toFixed(2))
      : null;
  const newInputReductionPct =
    medBaseNew && medOptNew !== null
      ? Number((((medBaseNew - medOptNew) / medBaseNew) * 100).toFixed(2))
      : null;

  const allPassed = optimized.every((r) => r.passed_screens === names.length);

  return {
    baseline,
    optimized,
    summary: {
      baseline_median_total: medBaseTotal,
      optimized_median_total: medOptTotal,
      total_reduction_pct: reductionPct,
      baseline_median_new_input: medBaseNew,
      optimized_median_new_input: medOptNew,
      new_input_reduction_pct: newInputReductionPct,
      all_optimized_passed: allPassed,
      meets_30pct_target: Boolean(allPassed && reductionPct !== null && reductionPct >= 30),
    },
  };
}
