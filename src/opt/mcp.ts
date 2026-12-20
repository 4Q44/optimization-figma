import { spawn } from "node:child_process";
import readline from "node:readline";

export interface ConnectOptions {
  fileName?: string;
  pageId?: string;
  sessionId?: string;
}

export async function connectAny(opts: ConnectOptions = {}) {
  const proc = spawn(process.execPath, ["figwright/packages/mcp/dist/index.mjs"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, FIGWRIGHT_AI_AUTOSTART: "0" },
  });
  const lines = readline.createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let id = 0;

  async function rpc(method: string, params: object) {
    const request = ++id;
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: request, method, params }) + "\n");
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error("MCP disconnected");
      const msg = JSON.parse(line.value);
      if (msg.id !== request) continue;
      if (msg.error) throw Error(JSON.stringify(msg.error));
      return msg.result;
    }
  }

  async function call(name: string, args: object) {
    const result = await rpc("tools/call", { name, arguments: args });
    if (result.isError) throw Error(JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  }

  try {
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "figwright-optimizer", version: "1" },
    });
    proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    let files: any[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await call("list_files", {});
      files = (res.files ?? []).filter((f: any) => {
        if (opts.sessionId && f.sessionId !== opts.sessionId) return false;
        if (opts.fileName && f.fileName !== opts.fileName) return false;
        if (opts.pageId && f.currentPage?.id !== opts.pageId) return false;
        return true;
      });
      if (files.length) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    if (!files.length) {
      throw Error("Không tìm thấy file Figma đang mở plugin Figwright.");
    }
    const target = files[0];
    await call("use_file", { sessionId: target.sessionId });
    return { call, file: target, close: () => proc.kill() };
  } catch (e) {
    proc.kill();
    throw e;
  }
}

export async function connect() {
  const proc = spawn(process.execPath, ["figwright/packages/mcp/dist/index.mjs"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, FIGWRIGHT_AI_AUTOSTART: "0" },
  });
  const lines = readline.createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method: string, params: object) {
    const request = ++id;
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: request, method, params }) + "\n");
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error("MCP disconnected");
      const msg = JSON.parse(line.value);
      if (msg.id !== request) continue;
      if (msg.error) throw Error(JSON.stringify(msg.error));
      return msg.result;
    }
  }
  async function call(name: string, args: object) {
    const result = await rpc("tools/call", { name, arguments: args });
    if (result.isError) throw Error(JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  }
  try {
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "figwright-baseline", version: "1" },
    });
    proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    let files: any[] = [];
    for (let i = 0; i < 12; i++) {
      files = (await call("list_files", {})).files.filter(
        (f: any) =>
          f.fileName === "test-optimize-figma" &&
          f.currentPage.id === "0:1" &&
          (!f.fileKey || f.fileKey === "k2lJubz8Rt8dSNqrngF2Km"),
      );
      if (files.length) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (files.length !== 1)
      throw Error("Expected exactly one connected test-optimize-figma on Page 1");
    await call("use_file", { sessionId: files[0].sessionId });
    return { call, close: () => proc.kill() };
  } catch (e) {
    proc.kill();
    throw e;
  }
}
