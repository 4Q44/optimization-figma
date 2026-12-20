import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { connectAny } from "./opt/mcp.ts";
import { compileGeneric, genericGrammar } from "./opt/spec.ts";
import { extractJson, runOptimized } from "./opt/run.ts";
import { getAgentConfig, runAgentTurn } from "./agent.ts";

export interface JobItem {
  id: string;
  name: string;
  sourceId?: string;
  frameId?: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  parentId?: string;
  status: "pending" | "generating" | "building" | "qa" | "repairing" | "verified" | "error";
  tokens: number;
  qaNotes?: string;
  error?: string;
  spec?: any;
  thumb?: string;
  png?: string;
}

export interface JobState {
  id: string;
  mode: "selection" | "copper-cove" | "repair";
  status: "idle" | "running" | "done" | "error";
  stepMessage: string;
  startedAt: number;
  elapsedMs: number;
  totalTokens: number;
  items: JobItem[];
  error?: string;
}

let currentJob: JobState = {
  id: "",
  mode: "selection",
  status: "idle",
  stepMessage: "Sẵn sàng",
  startedAt: 0,
  elapsedMs: 0,
  totalTokens: 0,
  items: [],
};

const frameRegistry = new Map<string, JobItem>();

function runCodexTurn(dir: string, tag: string, prompt: string, images: string[]) {
  const res = runAgentTurn({
    dir,
    tag,
    prompt,
    images,
    disableFigwrightMcp: true,
  });
  return { text: res.text, tokens: res.tokens };
}

async function writeChunkedBatch(
  call: (name: string, args: object) => Promise<any>,
  ops: Array<{ tool: string; params: Record<string, any> }>,
) {
  const firstSize = Math.min(ops.length, 3);
  const ans = await call("batch", { ops: ops.slice(0, firstSize) });
  const frameId: string = ans.results[0].nodeId;
  for (let offset = firstSize; offset < ops.length; offset += 3) {
    const chunk = ops.slice(offset, offset + 3).map((op) => ({
      ...op,
      params: Object.fromEntries(
        Object.entries(op.params).map(([k, v]) => [k, v === "$0" ? frameId : v]),
      ),
    }));
    await call("batch", { ops: chunk });
  }
  return frameId;
}

async function runSelectionJob(payload: {
  selection: Array<{ id: string; name: string; width: number; height: number }>;
  prompt: string;
  autoQa: boolean;
  fileName?: string;
  pageId?: string;
  sessionId?: string;
}) {
  const jobId = `job-${Date.now()}`;
  const jobDir = path.resolve("runs/plugin-jobs", jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  currentJob = {
    id: jobId,
    mode: "selection",
    status: "running",
    stepMessage: "Đang kết nối Figma…",
    startedAt: Date.now(),
    elapsedMs: 0,
    totalTokens: 0,
    items: payload.selection.map((s, idx) => ({
      id: `${idx + 1}`,
      name: s.name || `Screen ${idx + 1}`,
      sourceId: s.id,
      width: Math.max(100, Math.round(s.width || 375)),
      height: Math.max(100, Math.round(s.height || 812)),
      status: "pending",
      tokens: 0,
    })),
  };

  let client: Awaited<ReturnType<typeof connectAny>> | null = null;
  try {
    client = await connectAny({
      sessionId: payload.sessionId,
      fileName: payload.fileName,
      pageId: payload.pageId,
    });
    const pageId = payload.pageId || client.file.currentPage?.id || "0:1";

    for (const item of currentJob.items) {
      item.status = "generating";
      currentJob.stepMessage = `Đang chụp mẫu "${item.name}"…`;

      const { node } = await client.call("get_node", { nodeId: item.sourceId! });
      const width = Math.round(node.width || item.width);
      const height = Math.round(node.height || item.height);
      const targetX = Math.round((node.x ?? 0) + width + 60);
      const targetY = Math.round(node.y ?? 0);
      item.width = width;
      item.height = height;
      item.x = targetX;
      item.y = targetY;
      item.parentId = pageId;

      const thumbDir = path.join(jobDir, "thumbs");
      const thumbRes = await client.call("save_screenshots", {
        nodeIds: [item.sourceId!],
        format: "PNG",
        scale: 0.65,
        outDir: thumbDir,
      });
      const thumb = thumbRes.saved?.[0]?.path;
      if (!thumb || !fs.existsSync(thumb)) {
        throw Error(`Không chụp được ảnh mẫu cho "${item.name}"`);
      }
      item.thumb = thumb;

      currentJob.stepMessage = `AI đang thiết kế gọn "${item.name}"…`;
      const userReq = payload.prompt?.trim()
        ? `User request: ${payload.prompt.trim()}`
        : "Recreate this screen faithfully as clean editable Figma layers (frames, buttons, text).";
      const basePrompt = `${genericGrammar(width, height)}\nScreen name: ${item.name}.\n${userReq}\nNo tools. Return ONLY valid JSON.`;

      let spec: any = null;
      let ops: any[] = [];
      let lastErr = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        const extra = lastErr ? `\nFix validation error from previous attempt: ${lastErr}` : "";
        const turn = runCodexTurn(jobDir, `spec-${item.id}-${attempt}`, basePrompt + extra, [thumb]);
        item.tokens += turn.tokens;
        currentJob.totalTokens += turn.tokens;
        try {
          spec = extractJson(turn.text);
          ops = compileGeneric(spec, {
            parentId: pageId,
            title: `AI / ${item.name}`,
            x: targetX,
            y: targetY,
            width,
            height,
          });
          lastErr = "";
          break;
        } catch (e) {
          lastErr = String(e);
          if (attempt === 2) throw e;
        }
      }

      item.spec = spec;
      item.status = "building";
      currentJob.stepMessage = `Đang dựng "${item.name}" trên Figma (${ops.length} lớp)…`;
      let frameId = await writeChunkedBatch(client.call, ops);
      item.frameId = frameId;

      if (payload.autoQa) {
        item.status = "qa";
        currentJob.stepMessage = `Đang kiểm tra hiển thị "${item.name}"…`;
        const shotDir = path.join(jobDir, "screenshots");
        const shot = (
          await client.call("save_screenshots", {
            nodeIds: [frameId],
            format: "PNG",
            outDir: shotDir,
          })
        ).saved?.[0]?.path;
        item.png = shot;

        if (shot && fs.existsSync(shot)) {
          const qaTurn = runCodexTurn(
            jobDir,
            `qa-${item.id}`,
            `Inspect this rendered Figma screen (${width}x${height}) named "${item.name}". Check readability, alignment, overlap, clipping, and match with: ${userReq}. Reply ONLY JSON {"pass":true,"notes":"brief note"} or {"pass":false,"notes":"specific visual defects"}. No tools.`,
            [shot],
          );
          item.tokens += qaTurn.tokens;
          currentJob.totalTokens += qaTurn.tokens;
          const qa = extractJson(qaTurn.text);
          item.qaNotes = qa.notes;

          if (qa.pass === false) {
            item.status = "repairing";
            currentJob.stepMessage = `Đang tự sửa lỗi "${item.name}"…`;
            const repairPrompt =
              `${basePrompt}\nPrevious render had visual issues: ${qa.notes}\n` +
              `Previous JSON:\n${JSON.stringify(spec)}\n` +
              "Fix the issues and return ONLY the complete updated JSON.";
            const repTurn = runCodexTurn(jobDir, `repair-${item.id}`, repairPrompt, [shot, thumb]);
            item.tokens += repTurn.tokens;
            currentJob.totalTokens += repTurn.tokens;
            const fixedSpec = extractJson(repTurn.text);
            const fixedOps = compileGeneric(fixedSpec, {
              parentId: pageId,
              title: `AI / ${item.name}`,
              x: targetX,
              y: targetY,
              width,
              height,
            });
            await client.call("delete_nodes", { nodeIds: [frameId] });
            frameId = await writeChunkedBatch(client.call, fixedOps);
            item.frameId = frameId;
            item.spec = fixedSpec;
            item.qaNotes = "Đã tự sửa theo kiểm tra hiển thị";
          }
        }
      }

      item.status = "verified";
      frameRegistry.set(frameId, { ...item });
      currentJob.elapsedMs = Date.now() - currentJob.startedAt;
    }

    currentJob.status = "done";
    currentJob.elapsedMs = Date.now() - currentJob.startedAt;
    currentJob.stepMessage = `Hoàn tất ${currentJob.items.length} màn hình!`;
  } catch (e: any) {
    currentJob.status = "error";
    currentJob.error = e?.message || String(e);
    currentJob.stepMessage = "Có lỗi xảy ra: " + currentJob.error;
    currentJob.elapsedMs = Date.now() - currentJob.startedAt;
    const active = currentJob.items.find((i) => i.status !== "verified" && i.status !== "pending");
    if (active) {
      active.status = "error";
      active.error = currentJob.error;
    }
  } finally {
    client?.close();
  }
}

async function runRepairJob(payload: {
  frameId: string;
  instruction: string;
  fileName?: string;
  pageId?: string;
  sessionId?: string;
}) {
  const existing = frameRegistry.get(payload.frameId);
  if (!existing || !existing.spec) {
    throw Error("Chỉ hỗ trợ sửa nhanh các màn vừa dựng trong phiên này.");
  }

  const jobId = `repair-${Date.now()}`;
  const jobDir = path.resolve("runs/plugin-jobs", jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const prevItems = currentJob.items.length ? currentJob.items : [{ ...existing }];
  const targetItem = prevItems.find((i) => i.frameId === payload.frameId) ?? prevItems[0];
  targetItem.status = "repairing";

  currentJob = {
    id: jobId,
    mode: "repair",
    status: "running",
    stepMessage: `Đang sửa "${targetItem.name}" theo yêu cầu…`,
    startedAt: Date.now(),
    elapsedMs: 0,
    totalTokens: currentJob.totalTokens,
    items: prevItems,
  };

  let client: Awaited<ReturnType<typeof connectAny>> | null = null;
  try {
    client = await connectAny({
      sessionId: payload.sessionId,
      fileName: payload.fileName,
      pageId: payload.pageId,
    });
    const shotDir = path.join(jobDir, "screenshots");
    const shot = (
      await client.call("save_screenshots", {
        nodeIds: [payload.frameId],
        format: "PNG",
        outDir: shotDir,
      })
    ).saved?.[0]?.path;

    const repairPrompt =
      `${genericGrammar(targetItem.width, targetItem.height)}\n` +
      `Current JSON spec for "${targetItem.name}":\n${JSON.stringify(targetItem.spec)}\n` +
      `Apply this user change request: ${payload.instruction}\n` +
      "Keep all other elements intact. Return ONLY the complete updated JSON. No tools.";

    const images = [shot, targetItem.thumb].filter(Boolean) as string[];
    const turn = runCodexTurn(jobDir, "user-repair", repairPrompt, images);
    targetItem.tokens += turn.tokens;
    currentJob.totalTokens += turn.tokens;

    const fixedSpec = extractJson(turn.text);
    const fixedOps = compileGeneric(fixedSpec, {
      parentId: targetItem.parentId || payload.pageId || "0:1",
      title: `AI / ${targetItem.name}`,
      x: targetItem.x ?? 0,
      y: targetItem.y ?? 0,
      width: targetItem.width,
      height: targetItem.height,
    });

    currentJob.stepMessage = `Đang cập nhật "${targetItem.name}" trên Figma…`;
    await client.call("delete_nodes", { nodeIds: [payload.frameId] });
    const newFrameId = await writeChunkedBatch(client.call, fixedOps);

    frameRegistry.delete(payload.frameId);
    targetItem.frameId = newFrameId;
    targetItem.spec = fixedSpec;
    targetItem.status = "verified";
    targetItem.qaNotes = `Đã sửa: ${payload.instruction}`;
    frameRegistry.set(newFrameId, { ...targetItem });

    currentJob.status = "done";
    currentJob.elapsedMs = Date.now() - currentJob.startedAt;
    currentJob.stepMessage = `Đã cập nhật "${targetItem.name}"!`;
  } catch (e: any) {
    targetItem.status = "error";
    targetItem.error = e?.message || String(e);
    currentJob.status = "error";
    currentJob.error = targetItem.error;
    currentJob.stepMessage = "Lỗi khi sửa: " + targetItem.error;
    currentJob.elapsedMs = Date.now() - currentJob.startedAt;
  } finally {
    client?.close();
  }
}

async function runCopperCoveDemo(round: number) {
  const jobId = `demo-${Date.now()}`;
  currentJob = {
    id: jobId,
    mode: "copper-cove",
    status: "running",
    stepMessage: `Đang chạy bộ mẫu 4 màn Copper Cove (vòng ${round})…`,
    startedAt: Date.now(),
    elapsedMs: 0,
    totalTokens: 0,
    items: ["Home", "Settings", "Revisit Reward", "Add to Desktop"].map((name, idx) => ({
      id: `${idx + 1}`,
      name,
      width: 348,
      height: 766,
      status: "pending",
      tokens: 0,
    })),
  };

  try {
    const state = await runOptimized(round, { resume: true });
    for (const item of currentJob.items) {
      const s = state.screens?.[item.name];
      if (s) {
        item.frameId = s.frame;
        item.status = s.status === "verified" ? "verified" : "error";
        item.qaNotes = s.qa?.notes;
      }
    }
    currentJob.status = "done";
    currentJob.elapsedMs = Date.now() - currentJob.startedAt;
    currentJob.stepMessage = "Hoàn tất 4 màn Copper Cove!";
  } catch (e: any) {
    currentJob.status = "error";
    currentJob.error = e?.message || String(e);
    currentJob.stepMessage = "Có lỗi xảy ra: " + currentJob.error;
    currentJob.elapsedMs = Date.now() - currentJob.startedAt;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

export function startServer(port = 3056) {
  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);

    if (req.method === "GET" && url.pathname === "/health") {
      const cfg = getAgentConfig();
      sendJson(res, 200, {
        ok: true,
        port,
        provider: cfg.provider,
        model: cfg.model || "default",
        effort: cfg.effort || "default",
        busy: currentJob.status === "running",
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/job") {
      const sanitized = {
        ...currentJob,
        elapsedMs:
          currentJob.status === "running"
            ? Date.now() - currentJob.startedAt
            : currentJob.elapsedMs,
        items: currentJob.items.map(({ spec: _spec, ...rest }) => rest),
      };
      sendJson(res, 200, sanitized);
      return;
    }

    if (req.method === "POST" && url.pathname === "/generate") {
      if (currentJob.status === "running") {
        sendJson(res, 409, { error: "Đang có tác vụ chạy, vui lòng đợi xong." });
        return;
      }
      try {
        const body = await readBody(req);
        if (body.mode === "copper-cove") {
          const round = Number(body.round || 2);
          void runCopperCoveDemo(round);
          sendJson(res, 202, { ok: true, mode: "copper-cove" });
          return;
        }
        if (!Array.isArray(body.selection) || !body.selection.length) {
          sendJson(res, 400, { error: "Hãy chọn ít nhất 1 khung hoặc ảnh trên Figma trước." });
          return;
        }
        void runSelectionJob({
          selection: body.selection,
          prompt: String(body.prompt || ""),
          autoQa: body.autoQa !== false,
          fileName: body.fileName,
          pageId: body.pageId,
          sessionId: body.sessionId,
        });
        sendJson(res, 202, { ok: true, mode: "selection" });
      } catch (e: any) {
        sendJson(res, 400, { error: e?.message || String(e) });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/repair") {
      if (currentJob.status === "running") {
        sendJson(res, 409, { error: "Đang có tác vụ chạy, vui lòng đợi xong." });
        return;
      }
      try {
        const body = await readBody(req);
        if (!body.frameId || !body.instruction?.trim()) {
          sendJson(res, 400, { error: "Cần frameId và nội dung cần sửa." });
          return;
        }
        void runRepairJob(body);
        sendJson(res, 202, { ok: true });
      } catch (e: any) {
        sendJson(res, 400, { error: e?.message || String(e) });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  return new Promise<http.Server>((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      console.log(`\n✓ Figwright AI Companion đang chạy tại http://127.0.0.1:${port}`);
      console.log("  Quay lại Figma → mở plugin Figwright → chọn tab AI để sử dụng.\n");
      resolve(server);
    });
  });
}
