import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { compareRuns } from "../src/compare.ts";

const require = createRequire(import.meta.url);
const lib = require.resolve("@oai/artifact-tool", {
  paths: [
    process.env.ARTIFACT_MODULES ||
      path.join(
        process.env.HOME || "",
        ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules",
      ),
  ],
});
const { Workbook, SpreadsheetFile, FileBlob } = await import(lib);

const baseArg = process.argv[2] || "runs/baseline";
const optArg = process.argv[3] || "runs/optimized-1";
const out = process.argv[4] || path.join(optArg.split(",")[0], "compare.xlsx");

const cmp = compareRuns(baseArg.split(","), optArg.split(","));
const workbook = Workbook.create();
const summary = workbook.worksheets.add("So sánh A-B");

summary.getRange("A1:K1").merge();
summary.getRange("A1").values = [["FIGWRIGHT  /  Đối chứng A (Baseline) vs B (Optimized CLI)"]];
summary.getRange("A3:K3").values = [
  [
    "Nhánh / Run",
    "Màn đạt",
    "Lượt model",
    "Input",
    "Cached input",
    "Input mới",
    "Output",
    "Tổng token",
    "Token / màn đạt",
    "MCP calls",
    "Thời gian (s)",
  ],
];

let r = 4;
for (const [label, list] of [
  ["A - Baseline", cmp.baseline],
  ["B - Optimized", cmp.optimized],
]) {
  for (const run of list) {
    summary.getRange(`A${r}:K${r}`).values = [
      [
        `${label} (${path.basename(run.dir)})`,
        `${run.passed_screens}/4`,
        run.turns,
        run.input_tokens,
        run.cached_input_tokens,
        run.new_input_tokens,
        run.output_tokens,
        run.total_tokens,
        run.tokens_per_passed_screen,
        run.mcp_calls,
        Number((run.elapsed_ms / 1000).toFixed(1)),
      ],
    ];
    r++;
  }
}

r++;
summary.getRange(`A${r}:D${r}`).values = [
  [
    "Giảm tổng token (trung vị)",
    cmp.summary.total_reduction_pct !== null ? `${cmp.summary.total_reduction_pct}%` : "N/A",
    "Đạt mục tiêu >=30% & 4/4 màn",
    cmp.summary.meets_30pct_target ? "ĐẠT" : "CHƯA ĐẠT",
  ],
];

const perScreen = workbook.worksheets.add("Theo màn");
perScreen.getRange("A1:I1").values = [
  ["Run", "Màn", "Trạng thái", "Lượt", "Input", "Cached", "Input mới", "Output", "Tổng token"],
];
let sr = 2;
for (const run of [...cmp.baseline, ...cmp.optimized]) {
  for (const s of run.screens) {
    perScreen.getRange(`A${sr}:I${sr}`).values = [
      [
        path.basename(run.dir),
        s.screen,
        s.status,
        s.turns,
        s.input_tokens,
        s.cached_input_tokens,
        s.new_input_tokens,
        s.output_tokens,
        s.total_tokens,
      ],
    ];
    sr++;
  }
}

for (const [sheet, ranges, widths] of [
  [summary, ["A1:K1", "A3:K3"], [28, 11, 13, 15, 15, 15, 13, 16, 17, 12, 15]],
  [perScreen, ["A1:I1"], [18, 20, 15, 10, 15, 15, 15, 13, 16]],
]) {
  for (const range of ranges) {
    const f = sheet.getRange(range).format;
    f.fill = "#124B51";
    f.font.color = "#FFFFFF";
    f.font.bold = true;
  }
  widths.forEach((w, i) => {
    sheet.getRange(String.fromCharCode(65 + i) + "1").format.columnWidth = w;
  });
}

summary.getRange(`D4:J${r - 2}`).setNumberFormat("#,##0");
perScreen.getRange(`E2:I${Math.max(2, sr - 1)}`).setNumberFormat("#,##0");

fs.mkdirSync(path.dirname(out), { recursive: true });
await (await SpreadsheetFile.exportXlsx(workbook)).save(out);
const checked = await SpreadsheetFile.importXlsx(await FileBlob.load(out));
console.log("Saved", out);
console.log(checked.worksheets.items[0].getRange(`A3:K${r}`).values);
