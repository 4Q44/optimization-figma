// Daily task log: logs/YYYY-MM-DD/tasks.jsonl, one JSON object per line.
// type "command": one CLI invocation; "screen": one screen result; "turn": one agent call.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

export const LOG_ROOT = process.env.TASKLOG_DIR || "logs";
export const RUN_ID = process.env.TASKLOG_RUN || randomUUID().slice(0, 8);

const git = spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout?.trim() || null;
const dirty = !!spawnSync("git", ["status", "--porcelain", "src"], { encoding: "utf8" }).stdout?.trim();

const day = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; // local date
};

export function logEvent(type: "command" | "screen" | "turn", data: Record<string, unknown>) {
  if (process.env.TASKLOG_DISABLE === "1" || process.env.NODE_TEST_CONTEXT) return; // tests stay out of real logs
  try {
    const dir = path.join(LOG_ROOT, day());
    fs.mkdirSync(dir, { recursive: true });
    const rec = { ts: new Date().toISOString(), type, run: RUN_ID, git, dirty, ...data };
    fs.appendFileSync(path.join(dir, "tasks.jsonl"), JSON.stringify(rec) + "\n");
  } catch (e) {
    console.error("[tasklog] write failed:", e); // logging must never break a run
  }
}

export function readLogs(root = LOG_ROOT, days = 30): any[] {
  if (!fs.existsSync(root)) return [];
  const dirs = fs.readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-days);
  return dirs.flatMap((d) => {
    const f = path.join(root, d, "tasks.jsonl");
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap((l) => {
      try {
        return [{ ...JSON.parse(l), day: d }];
      } catch {
        return []; // a torn last line from a killed process
      }
    });
  });
}

const tok = (u: any) => (u ? Number(u.input_tokens || 0) + Number(u.output_tokens || 0) : 0);
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fmt = (n: number) => n.toLocaleString("en-US");
const sec = (ms: number) => (ms / 1000).toFixed(1) + "s";

export function summarize(recs: any[]) {
  const turns = recs.filter((r) => r.type === "turn");
  const screens = recs.filter((r) => r.type === "screen");
  const commands = recs.filter((r) => r.type === "command");
  const group = (rows: any[], key: (r: any) => string) => {
    const m = new Map<string, any[]>();
    for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return [...m.entries()];
  };
  const byDay = group(turns, (r) => r.day).map(([d, rs]) => ({
    day: d,
    turns: rs.length,
    tokens: rs.reduce((n, r) => n + tok(r.usage), 0),
    failed: rs.filter((r) => !r.ok).length,
  }));
  const byModel = group(turns, (r) => `${r.provider} · ${r.model || "default"} · ${r.effort || "-"}`).map(([k, rs]) => ({
    key: k,
    turns: rs.length,
    failed: rs.filter((r) => !r.ok).length,
    input: rs.reduce((n, r) => n + Number(r.usage?.input_tokens || 0), 0),
    cached: rs.reduce((n, r) => n + Number(r.usage?.cached_input_tokens || 0), 0),
    output: rs.reduce((n, r) => n + Number(r.usage?.output_tokens || 0), 0),
    ms: rs.reduce((n, r) => n + Number(r.elapsed_ms || 0), 0),
  }));
  const byCmd = group(screens, (r) => r.cmd).map(([k, rs]) => {
    const ok = rs.filter((r) => r.status === "verified");
    const tokens = rs.reduce((n, r) => n + tok(r.usage), 0);
    return {
      key: k,
      screens: rs.length,
      verified: ok.length,
      tokens,
      perVerified: ok.length ? Math.round(tokens / ok.length) : null,
      calls: rs.reduce((n, r) => n + Number(r.calls || 0), 0),
      repairs: rs.reduce((n, r) => n + Number(r.repairs || 0), 0),
    };
  });
  return { turns, screens, commands, byDay, byModel, byCmd };
}

export function renderDashboard(recs: any[]): string {
  const s = summarize(recs);
  const totalTokens = s.turns.reduce((n, r) => n + tok(r.usage), 0);
  const verified = s.screens.filter((r) => r.status === "verified").length;
  const failedTurns = s.turns.filter((r) => !r.ok).length;

  // One series (tokens/day): single hue, no legend; native <title> tooltip per bar.
  const W = 720, H = 220, pad = 40, n = s.byDay.length || 1;
  const max = Math.max(1, ...s.byDay.map((d) => d.tokens));
  const bw = Math.min(48, (W - pad * 2) / n - 2);
  const bars = s.byDay
    .map((d, i) => {
      const h = ((H - pad * 2) * d.tokens) / max;
      const x = pad + i * ((W - pad * 2) / n) + 1;
      return `<g><title>${d.day}: ${fmt(d.tokens)} tokens, ${d.turns} turns, ${d.failed} failed</title>
<rect x="${x}" y="${pad}" width="${bw + 2}" height="${H - pad * 2}" fill="transparent"/>
${h > 0 ? "" : "<!--"}<path d="M${x},${H - pad} v${-Math.max(0, h - 4)} q0,-4 4,-4 h${bw - 8} q4,0 4,4 v${Math.max(0, h - 4)} z" fill="var(--series-1)"/>${h > 0 ? "" : "-->"}
<text x="${x + bw / 2}" y="${H - pad + 16}" text-anchor="middle" class="ax">${d.day.slice(5)}</text></g>`;
    })
    .join("");

  const table = (head: string[], rows: unknown[][]) =>
    `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
      .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;

  const recent = [...s.screens, ...s.commands].sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, 100);

  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Figwright task log</title>
<style>
:root{--surface-1:#fff;--text-primary:#191919;--text-secondary:#666;--grid:#e5e5e5;--series-1:#257de0}
@media (prefers-color-scheme:dark){:root{--surface-1:#191919;--text-primary:#efefef;--text-secondary:#9c9c9c;--grid:#333;--series-1:#338ced}}
body{font:14px/1.45 system-ui,sans-serif;background:var(--surface-1);color:var(--text-primary);margin:24px auto;max-width:1100px;padding:0 16px}
h1{font-size:20px}h2{font-size:15px;margin-top:28px}
.tiles{display:flex;gap:12px;flex-wrap:wrap}.tile{border:1px solid var(--grid);border-radius:8px;padding:10px 14px;min-width:140px}
.tile b{display:block;font-size:22px}.tile span,.ax,.muted{color:var(--text-secondary);font-size:12px}.ax{fill:var(--text-secondary)}
table{border-collapse:collapse;width:100%;font-size:12.5px}th,td{text-align:left;padding:4px 8px;border-bottom:1px solid var(--grid);vertical-align:top}
td{max-width:380px;overflow-wrap:anywhere}g:hover path{opacity:.8}
</style></head><body>
<h1>Figwright task log</h1><p class="muted">Sinh lúc ${new Date().toLocaleString("vi-VN")} · ${s.byDay.length} ngày có agent turn · ${recs.length} bản ghi</p>
<div class="tiles">
<div class="tile"><b>${fmt(totalTokens)}</b><span>tokens (input + output)</span></div>
<div class="tile"><b>${s.turns.length}</b><span>agent turns · ${failedTurns} lỗi</span></div>
<div class="tile"><b>${verified}/${s.screens.length}</b><span>màn verified</span></div>
<div class="tile"><b>${s.commands.length}</b><span>lệnh CLI</span></div>
</div>
<h2>Tokens theo ngày</h2>
<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Tokens per day">
<line x1="${pad}" x2="${W - pad}" y1="${H - pad}" y2="${H - pad}" stroke="var(--grid)"/>
<text x="${pad}" y="${pad - 8}" class="ax">max ${fmt(max)}</text>${bars}</svg>
${table(["Ngày", "Turns", "Tokens", "Lỗi"], s.byDay.map((d) => [d.day, d.turns, fmt(d.tokens), d.failed]))}
<h2>Theo provider · model · effort</h2>
${table(["Agent", "Turns", "Lỗi", "Input", "Cached", "Output", "Thời gian"], s.byModel.map((m) => [m.key, m.turns, m.failed, fmt(m.input), fmt(m.cached), fmt(m.output), sec(m.ms)]))}
<h2>Theo lệnh (kết quả từng màn)</h2>
${table(["Lệnh", "Màn", "Verified", "Tokens", "Tokens / màn verified", "MCP calls", "Repairs"], s.byCmd.map((c) => [c.key, c.screens, c.verified, fmt(c.tokens), c.perVerified == null ? "-" : fmt(c.perVerified), c.calls, c.repairs]))}
<h2>Gần đây (100 bản ghi)</h2>
${table(["Lúc", "Loại", "Lệnh", "File / màn", "Agent", "Trạng thái", "Tokens", "Thời gian", "Lỗi"], recent.map((r) => [
    r.ts.replace("T", " ").slice(0, 19), r.type, r.cmd, r.type === "screen" ? `${r.file ?? ""} / ${r.screen?.name ?? ""}` : (r.args ?? []).join(" "),
    r.provider ? `${r.provider} ${r.model ?? ""}` : "", r.status, r.usage ? fmt(tok(r.usage)) : "", r.elapsed_ms ? sec(r.elapsed_ms) : "", r.error ? String(r.error).slice(0, 200) : "",
  ]))}
</body></html>`;
}

export function writeDashboard(out = path.join(LOG_ROOT, "dashboard.html"), days = 30) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, renderDashboard(readLogs(LOG_ROOT, days)));
  return out;
}
