import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function resolveCodexBin(): string {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;

  const which = spawnSync("which", ["codex"], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();

  const candidates = [
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
  ];

  const daemonDir = path.join(os.homedir(), ".codex/packages/app-server-daemon/releases");
  if (fs.existsSync(daemonDir)) {
    const releases = fs
      .readdirSync(daemonDir)
      .sort()
      .reverse()
      .map((entry) => path.join(daemonDir, entry, "bin/codex"));
    candidates.push(...releases);
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return "codex";
}
