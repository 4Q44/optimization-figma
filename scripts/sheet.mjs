import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { inspect } from "../src/metrics.ts";
const require = createRequire(import.meta.url);
const lib = require.resolve("@oai/artifact-tool", {
  paths: [
    process.env.ARTIFACT_MODULES ||
      path.join(
        process.env.HOME,
        ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules",
      ),
  ],
});
const { Workbook, SpreadsheetFile, FileBlob } = await import(lib);
const dir = process.argv[2] || "runs/baseline",
  out = process.argv[3] || path.join(dir, "baseline.xlsx");
const state = JSON.parse(fs.readFileSync(path.join(dir, "state.json")));
const labels = ["Home", "Settings", "Revisit Reward", "Add to Desktop"];
const workbook = Workbook.create(),
  sheet = workbook.worksheets.add("Baseline");
sheet.getRange("A1:M1").merge();
sheet.getRange("A1").values = [["FIGWRIGHT  /  Baseline · Astra 6.2 Medium"]];
sheet.getRange("A3:M3").values = [
  [
    "Màn",
    "Trạng thái",
    "Số lượt",
    "Input",
    "Cached input",
    "Input mới",
    "Output",
    "Tổng token",
    "MCP calls",
    "Frame ID",
    "Ảnh kiểm tra",
    "Thời gian (s)¹",
    "Lượt thiếu usage",
  ],
];
const logs = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".jsonl"))
  .sort();
const details = workbook.worksheets.add("Lượt chạy");
details.getRange("A1:H1").values = [
  ["Màn", "Log", "Thread", "Input", "Cached", "Output", "Quyền bị chặn", "Kết quả"],
];
let row = 2;
for (const [i, label] of labels.entries()) {
  const entry = state.screens[label],
    r = i + 4;
  const reports = logs
    .filter((f) => f.startsWith(i + 1 + "-"))
    .map((f) => inspect(path.join(dir, f)));
  const start = row;
  for (const rep of reports) {
    const u = rep.usage;
    details.getRange("A" + row + ":H" + row).values = [
      [
        label,
        path.basename(rep.file),
        rep.thread || "",
        u?.input_tokens ?? null,
        u?.cached_input_tokens ?? null,
        u?.output_tokens ?? null,
        rep.denied ? "Có" : "",
        entry?.log === path.resolve(rep.file)
          ? entry.status
          : rep.denied
            ? "awaiting_approval"
            : "Lượt trước",
      ],
    ];
    row++;
  }
  sheet.getRange("A" + r + ":M" + r).values = [
    [
      label,
      entry?.status ?? "Chưa chạy",
      reports.length,
      null,
      null,
      null,
      null,
      null,
      reports.reduce((n, a) => n + a.calls, 0),
      entry?.frame ?? "",
      entry?.png ? path.basename(entry.png) : "",
      entry?.elapsed_ms ? entry.elapsed_ms / 1000 : null,
      reports.filter((a) => !a.usage).length,
    ],
  ];
  if (reports.some((a) => a.usage)) {
    for (const [target, col] of [
      ["D", "D"],
      ["E", "E"],
      ["G", "F"],
    ])
      sheet.getRange(target + r).formulas = [
        ["=SUM('Lượt chạy'!" + col + start + ":" + col + (row - 1) + ")"],
      ];
    sheet.getRange("F" + r).formulas = [["=D" + r + "-E" + r]];
    sheet.getRange("H" + r).formulas = [["=D" + r + "+G" + r]];
  }
}
sheet.getRange("A8").values = [["Tổng đo được"]];
for (const c of "CDEFGHIM") sheet.getRange(c + "8").formulas = [["=SUM(" + c + "4:" + c + "7)"]];
sheet.getRange("A10:M10").merge();
sheet.getRange("A10").values = [
  [
    "Tổng token = input + output. Cached input đã nằm trong input. Các lượt chưa có usage để trống.",
  ],
];
sheet.getRange("A11:M11").merge();
sheet.getRange("A11").values = [
  [
    "Phạm vi: dựng và kiểm tra từng màn. Đọc nguồn và tạo asset đã đo riêng ở sheet trước. ¹ Thời gian của lượt mới nhất.",
  ],
];
for (const [s, ranges, widths] of [
  [sheet, ["A1:M1", "A3:M3", "A8:M8"], [21, 22, 12, 17, 17, 17, 16, 18, 13, 14, 22, 20, 20]],
  [details, ["A1:H1"], [22, 30, 44, 17, 17, 17, 22, 22]],
]) {
  for (const r of ranges) {
    const f = s.getRange(r).format;
    f.fill = "#124B51";
    f.font.color = "#FFFFFF";
    f.font.bold = true;
  }
  widths.forEach((w, i) => (s.getRange(String.fromCharCode(65 + i) + "1").format.columnWidth = w));
}
sheet.getRange("D4:I8").setNumberFormat("#,##0");
await (await SpreadsheetFile.exportXlsx(workbook)).save(out);
const checked = await SpreadsheetFile.importXlsx(await FileBlob.load(out));
console.log(checked.worksheets.items[0].getRange("A4:J8").values);
