import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { connect } from "./mcp.ts";
import { findScreens } from "./discover.ts";

export const names = ["Home", "Settings", "Revisit Reward", "Add to Desktop"];
export const ids = ["1:7", "1:8", "1:9", "1:10"];
export const hash = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
export const cache = "runs/source-cache";

export function save(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(value, null, 2));
  fs.renameSync(file + ".tmp", file);
}

export interface McpClient {
  call: (name: string, args: object) => Promise<any>;
  close: () => void;
}

export interface RefreshOptions {
  client?: McpClient;
  cacheDir?: string;
  assetsDir?: string;
  inventoryFile?: string;
  scope?: string; // section id/name to restrict auto-discovery
  size?: string; // "WxH" to force screen size
}

export async function refresh(opts: RefreshOptions = {}) {
  const ownsClient = !opts.client;
  const m = opts.client ?? (await connect());
  const cacheDir = opts.cacheDir ?? cache;
  const assetsDir = opts.assetsDir ?? "benchmark/assets";
  const inventoryFile = opts.inventoryFile ?? "benchmark/inventory.txt";

  try {
    const { node } = await m.call("get_node", { nodeId: "1:2" });
    const dir = path.resolve(cacheDir);
    if (!node || opts.scope || opts.size) return await refreshGeneric(m, dir, opts);
    const assets = Object.fromEntries(
      fs
        .readdirSync(assetsDir)
        .filter((f) => f.endsWith(".svg"))
        .sort()
        .map((f) => [f.slice(0, -4), hash(fs.readFileSync(path.join(assetsDir, f)))]),
    );

    const refs = ids.map((id) => node.children.find((n: any) => n.id === id));
    if (refs.some((n) => !n || n.type !== "RECTANGLE")) {
      throw Error("Source references missing");
    }

    const fills = await m.call("save_image_fills", { nodeIds: ids, outDir: path.join(dir, "originals") });
    const descriptions = fs
      .readFileSync(inventoryFile, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("| 0"))
      .map((l) => l.split("|")[4].trim());

    const screens = [];
    for (const [i, n] of refs.entries()) {
      const fill = fills.nodes.find((r: any) => r.nodeId === n.id)?.images[0];
      if (!fill?.path) throw Error("Missing reference image");
      const key = hash(JSON.stringify([n, fill.imageHash]));
      const outDir = path.join(dir, key);
      const thumb = path.join(outDir, n.id.replace(":", "-") + ".png");
      if (!fs.existsSync(thumb)) {
        await m.call("save_screenshots", { nodeIds: [n.id], format: "PNG", scale: 0.65, outDir });
      }
      if (!fs.existsSync(thumb)) throw Error("Missing thumbnail");
      screens.push({
        name: names[i],
        id: n.id,
        width: n.width,
        height: n.height,
        key,
        thumb,
        brief: descriptions[i],
      });
    }

    const manifest = {
      file: (m as any).file?.fileName,
      page: (m as any).file?.currentPage?.id,
      section: "1:2",
      assets,
      screens,
    };
    save(path.join(cacheDir, "manifest.json"), manifest);
    return manifest;
  } finally {
    if (ownsClient) m.close();
  }
}

// Any file: discover screens, export a thumbnail each, brief = nearby label text.
async function refreshGeneric(m: McpClient, dir: string, opts: RefreshOptions) {
  const page = await m.call("get_document", {});
  const found = findScreens(page, opts);
  const meta = await m.call("get_metadata", {});
  const screens = [];
  for (const s of found) {
    const key = hash(JSON.stringify(s));
    const outDir = path.join(dir, key);
    const thumb = path.join(outDir, s.id.replace(":", "-") + ".png");
    if (!fs.existsSync(thumb)) {
      await m.call("save_screenshots", { nodeIds: [s.id], format: "PNG", scale: 0.65, outDir });
    }
    if (!fs.existsSync(thumb)) throw Error("Missing thumbnail for " + s.name);
    screens.push({ ...s, key, thumb, brief: s.label || s.name });
  }
  const manifest = { file: meta.fileName, page: page.pageId, assets: {}, screens };
  save(path.join(dir, "manifest.json"), manifest);
  return manifest;
}
