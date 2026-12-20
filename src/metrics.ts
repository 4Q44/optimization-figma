import fs from "node:fs";
export function events(file: string): any[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line, i, lines) => {
      try {
        return [JSON.parse(line)];
      } catch (e) {
        if (i === lines.length - 1) return [];
        throw e;
      }
    });
}
export function inspect(file: string) {
  const log = events(file),
    turns = log.filter((e) => e.type === "turn.completed"),
    calls = log.filter((e) => e.type === "item.completed" && e.item.type === "mcp_tool_call");
  const denied = calls.some((e) => /approval|permission denied/i.test(e.item.error?.message ?? ""));
  const usage = turns.length
    ? Object.fromEntries(
        ["input_tokens", "cached_input_tokens", "output_tokens"].map((key) => [
          key,
          turns.reduce((n, e) => n + e.usage[key], 0),
        ]),
      )
    : null;
  return {
    file,
    usage,
    denied,
    calls: calls.length,
    thread: log.find((e) => e.thread_id)?.thread_id,
  };
}
