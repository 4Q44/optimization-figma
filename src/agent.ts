import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inspect } from "./metrics.ts";
import { resolveCodexBin } from "./codex.ts";
import { logEvent } from "./tasklog.ts";

export type AgentProvider = "codex" | "claude" | "gemini" | "custom";

export interface AgentConfig {
  provider: AgentProvider;
  model: string;
  effort: string;
  customCmd?: string;
}

export function getAgentConfig(): AgentConfig {
  const rawProvider = (process.env.AGENT_PROVIDER || "codex").toLowerCase();
  const provider: AgentProvider =
    rawProvider === "claude" || rawProvider === "gemini" || rawProvider === "custom"
      ? rawProvider
      : "codex";

  const defaultModel = provider === "codex" ? "gpt-6.2-astra" : "";
  const defaultEffort = provider === "codex" ? "medium" : "";

  return {
    provider,
    model: process.env.AGENT_MODEL ?? defaultModel,
    effort: process.env.AGENT_EFFORT ?? defaultEffort,
    customCmd: process.env.AGENT_CMD,
  };
}

export interface AgentTurnOptions {
  dir: string;
  tag: string;
  filePrefix?: string;
  prompt: string;
  images?: string[];
  disableFigwrightMcp?: boolean;
  config?: Partial<AgentConfig>;
}

export interface AgentTurnResult {
  text: string;
  tokens: number;
  usage: { input_tokens: number; cached_input_tokens: number; output_tokens: number } | null;
  logFile: string;
}

function writeNormalizedLog(
  logFile: string,
  usage: { input_tokens: number; cached_input_tokens: number; output_tokens: number } | null,
  raw?: unknown,
) {
  const lines: string[] = [];
  if (raw !== undefined) lines.push(JSON.stringify({ type: "agent.raw", data: raw }));
  if (usage) lines.push(JSON.stringify({ type: "turn.completed", usage }));
  fs.writeFileSync(logFile, lines.join("\n") + (lines.length ? "\n" : ""));
}

export function runAgentTurn(opts: AgentTurnOptions): AgentTurnResult {
  const cfg = { ...getAgentConfig(), ...opts.config };
  const start = Date.now();
  const base = {
    cmd: process.env.TASKLOG_CMD,
    tag: opts.tag,
    screen: opts.filePrefix,
    provider: cfg.provider,
    model: cfg.model,
    effort: cfg.effort,
    figwright_mcp: opts.disableFigwrightMcp === false,
    images: opts.images?.length ?? 0,
    prompt_chars: opts.prompt.length,
    prompt: opts.prompt,
  };
  try {
    const r = runAgentTurnInner(opts);
    logEvent("turn", { ...base, ok: true, elapsed_ms: Date.now() - start, usage: r.usage, output_chars: r.text.length, log: r.logFile });
    return r;
  } catch (e) {
    logEvent("turn", { ...base, ok: false, elapsed_ms: Date.now() - start, error: String(e) });
    throw e;
  }
}

function runAgentTurnInner(opts: AgentTurnOptions): AgentTurnResult {
  const cfg: AgentConfig = { ...getAgentConfig(), ...opts.config };
  const images = opts.images ?? [];
  fs.mkdirSync(opts.dir, { recursive: true });
  const namePart = opts.filePrefix
    ? `${opts.filePrefix}-${Date.now()}-${opts.tag}`
    : `${Date.now()}-${opts.tag}`;
  const base = path.join(opts.dir, namePart);
  const logFile = base + ".jsonl";
  const errFile = base + ".stderr";
  const outFile = base + ".txt";

  if (cfg.provider === "codex") {
    const codexBin = resolveCodexBin();
    const fd = fs.openSync(logFile, "wx");
    const err = fs.openSync(errFile, "wx");
    try {
      const args = [
        "exec",
        "--disable",
        "multi_agent",
        "--approve-for-me",
        "--skip-git-repo-check",
      ];
      if (cfg.model) args.push("-m", cfg.model);
      if (cfg.effort) args.push("-c", `model_reasoning_effort="${cfg.effort}"`);
      if (opts.disableFigwrightMcp !== false) {
        args.push("-c", "mcp_servers.figwright.enabled=false");
      }
      args.push("--json");
      for (const img of images) args.push("-i", img);
      args.push("-o", outFile, opts.prompt);

      const res = spawnSync(codexBin, args, { stdio: ["ignore", fd, err] });
      const rep = inspect(logFile);
      if (res.status !== 0 || !rep.usage) {
        const failLine = fs
          .readFileSync(logFile, "utf8")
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
      const usage = rep.usage as {
        input_tokens: number;
        cached_input_tokens: number;
        output_tokens: number;
      };
      return {
        text: fs.readFileSync(outFile, "utf8"),
        tokens: usage.input_tokens + usage.output_tokens,
        usage,
        logFile,
      };
    } finally {
      fs.closeSync(fd);
      fs.closeSync(err);
    }
  }

  if (cfg.provider === "claude") {
    const fullPrompt = images.length
      ? `${opts.prompt}\n\nReference image file(s) to inspect:\n${images.map((p) => `- ${p}`).join("\n")}`
      : opts.prompt;
    const args = ["-p", "--output-format", "json"];
    if (cfg.model) args.push("--model", cfg.model);
    if (opts.disableFigwrightMcp !== false) {
      args.push("--disallowedTools", "mcp__figwright__*");
    }
    args.push(fullPrompt);

    const res = spawnSync(process.env.CLAUDE_BIN || "claude", args, {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    fs.writeFileSync(errFile, res.stderr || "");
    if (res.status !== 0) {
      throw Error(`Claude CLI failed (exit ${res.status}): ${(res.stderr || res.stdout || "").slice(0, 300)}`);
    }
    const parsed = JSON.parse(res.stdout || "{}");
    const text = typeof parsed.result === "string" ? parsed.result : String(res.stdout || "");
    fs.writeFileSync(outFile, text);
    const u = parsed.usage || {};
    const usage = {
      input_tokens: Number(u.input_tokens || 0) + Number(u.cache_read_input_tokens || 0) + Number(u.cache_creation_input_tokens || 0),
      cached_input_tokens: Number(u.cache_read_input_tokens || 0),
      output_tokens: Number(u.output_tokens || 0),
    };
    writeNormalizedLog(logFile, usage, parsed);
    return { text, tokens: usage.input_tokens + usage.output_tokens, usage, logFile };
  }

  if (cfg.provider === "gemini") {
    const fullPrompt = images.length
      ? `${opts.prompt}\n\nReference image file(s) to inspect:\n${images.map((p) => `- ${p}`).join("\n")}`
      : opts.prompt;
    const args = ["-p", fullPrompt, "--output-format", "json"];
    if (cfg.model) args.push("-m", cfg.model);

    const res = spawnSync(process.env.GEMINI_BIN || "gemini", args, {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    fs.writeFileSync(errFile, res.stderr || "");
    if (res.status !== 0) {
      throw Error(`Gemini CLI failed (exit ${res.status}): ${(res.stderr || res.stdout || "").slice(0, 300)}`);
    }
    let text = res.stdout || "";
    let usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
    try {
      const parsed = JSON.parse(res.stdout || "{}");
      text = typeof parsed.response === "string" ? parsed.response : text;
      const stats = parsed.stats?.models ? Object.values(parsed.stats.models) : [];
      for (const m of stats as any[]) {
        usage.input_tokens += Number(m?.tokens?.prompt || 0);
        usage.cached_input_tokens += Number(m?.tokens?.cached || 0);
        usage.output_tokens += Number(m?.tokens?.candidates || 0);
      }
      writeNormalizedLog(logFile, usage, parsed);
    } catch {
      writeNormalizedLog(logFile, usage);
    }
    fs.writeFileSync(outFile, text);
    return { text, tokens: usage.input_tokens + usage.output_tokens, usage, logFile };
  }

  if (cfg.provider === "custom") {
    if (!cfg.customCmd) {
      throw Error("AGENT_PROVIDER=custom requires AGENT_CMD to be set");
    }
    const promptFile = base + ".prompt.txt";
    fs.writeFileSync(promptFile, opts.prompt);
    const res = spawnSync(cfg.customCmd, {
      shell: true,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      env: {
        ...process.env,
        AGENT_PROMPT_FILE: promptFile,
        AGENT_IMAGES_JSON: JSON.stringify(images),
        AGENT_OUT_FILE: outFile,
        AGENT_MODEL: cfg.model,
        AGENT_EFFORT: cfg.effort,
      },
    });
    fs.writeFileSync(errFile, res.stderr || "");
    if (res.status !== 0) {
      throw Error(`Custom agent failed (exit ${res.status}): ${(res.stderr || res.stdout || "").slice(0, 300)}`);
    }
    const text = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : res.stdout || "";
    fs.writeFileSync(outFile, text);
    const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
    writeNormalizedLog(logFile, usage);
    return { text, tokens: 0, usage, logFile };
  }

  throw Error("Unsupported AGENT_PROVIDER: " + cfg.provider);
}
