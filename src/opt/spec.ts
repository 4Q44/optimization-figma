import fs from "node:fs";
import path from "node:path";
import { names } from "./manifest.ts";

export const grammar =
  'Return only JSON {"layers":[...]} in stacking order. Arrays: ' +
  '["text",label,x,y,width,fontSize,"Regular|Semi Bold|Bold","#RRGGBB","LEFT|CENTER|RIGHT"]; ' +
  '["box",name,x,y,width,height,radius,"#RRGGBB"] or ["box",name,x,y,width,height,radius,"#RRGGBB","#STROKE",strokeWeight]; ' +
  '["asset",assetName,x,y,width,height]. ' +
  "A button is a box then a text. Coordinates in a 348x766 frame. No markdown. " +
  "Single line unless explicitly wrapping. All text must fit. Home background deep teal #092F32. " +
  "Other screens automatically clone Home and add dark scrim, so only design foreground. " +
  "Draw original Copper Cove artwork using provided asset names; preserve required CTA and menu illustrations. " +
  "High contrast, intentional spacing. Use only English UI labels.";

export function solid(hex: string, opacity = 1) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw Error("Invalid color " + hex);
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)!
    .map((c) => parseInt(c, 16) / 255);
  return [{ type: "SOLID", color: { r, g, b }, opacity }];
}

export function compile(
  spec: any,
  index: number,
  title: string,
  y: number,
  home?: string,
  assetsDir = "benchmark/assets",
) {
  if (!spec || !Array.isArray(spec.layers) || !spec.layers.length || spec.layers.length > 100 || !names[index]) {
    throw Error("Invalid screen spec");
  }
  const ops: Array<{ tool: string; params: Record<string, any> }> = [];
  const add = (tool: string, params: Record<string, any>) => ops.push({ tool, params });
  const x = 3000 + 420 * index;

  if (index) {
    if (!home) throw Error("Home required");
    add("clone_node", { nodeId: home });
    add("rename_node", { nodeId: "$0", name: title });
    add("set_position", { nodeId: "$0", x, y });
    add("create_frame", {
      parentId: "$0",
      name: "Dim Home",
      width: 348,
      height: 766,
      x: 0,
      y: 0,
      fills: solid("#061B1E", 0.91),
    });
  } else {
    add("create_frame", {
      parentId: "0:1",
      name: title,
      x,
      y,
      width: 348,
      height: 766,
      fills: solid("#092F32"),
    });
  }

  for (const layer of spec.layers) {
    if (!Array.isArray(layer)) throw Error("Invalid layer");
    const [kind, name, lx, ly, width, h, a, b, c, d] = layer;
    if (
      typeof name !== "string" ||
      !name ||
      ![lx, ly, width, h].every(Number.isFinite) ||
      Math.min(lx, ly) < 0 ||
      width <= 0 ||
      h <= 0 ||
      lx + width > 348 ||
      ly + h > 766
    ) {
      throw Error("Invalid bounds: " + JSON.stringify(layer));
    }

    const common = { parentId: "$0", x: lx, y: ly, width };

    if (
      kind === "text" &&
      layer.length === 9 &&
      ["Regular", "Semi Bold", "Bold"].includes(a) &&
      ["LEFT", "CENTER", "RIGHT"].includes(c)
    ) {
      add("create_text", {
        ...common,
        characters: name,
        fontSize: h,
        fontName: { family: "Inter", style: a },
        textAlignHorizontal: c,
        fills: solid(b),
      });
    } else if (
      kind === "box" &&
      (layer.length === 8 || layer.length === 9 || layer.length === 10) &&
      Number.isFinite(a) &&
      a >= 0
    ) {
      const frameParams: Record<string, any> = {
        ...common,
        name,
        height: h,
        cornerRadius: a,
        fills: solid(b),
      };
      if (layer.length >= 9) {
        frameParams.strokes = solid(c);
        frameParams.strokeAlign = "INSIDE";
        const weight = layer.length === 10 ? d : 1.5;
        if (!Number.isFinite(weight) || weight <= 0) {
          throw Error("Invalid stroke weight: " + JSON.stringify(layer));
        }
        frameParams.strokeWeight = weight;
      }
      add("create_frame", frameParams);
    } else if (kind === "asset" && layer.length === 6 && /^[a-z0-9-]+$/.test(name)) {
      const svgPath = path.join(assetsDir, name + ".svg");
      if (!fs.existsSync(svgPath)) throw Error("Unknown asset: " + name);
      add("import_svg", {
        ...common,
        name,
        height: h,
        svg: fs.readFileSync(svgPath, "utf8"),
      });
    } else {
      throw Error("Unsupported layer: " + JSON.stringify(layer));
    }
  }

  return ops;
}

export function genericGrammar(width: number, height: number): string {
  return (
    `Return ONLY JSON {"bg":"#RRGGBB","layers":[...]} in stacking order for a ${width}x${height} editable Figma frame. ` +
    'Layer tuples: ' +
    '["text",label,x,y,width,fontSize,"Regular|Semi Bold|Bold","#RRGGBB","LEFT|CENTER|RIGHT"]; ' +
    '["box",name,x,y,width,height,radius,"#RRGGBB"] or ["box",name,x,y,width,height,radius,"#RRGGBB","#STROKE",strokeWeight]. ' +
    "A button is a box followed by a text layer. " +
    `All coordinates must satisfy 0 <= x, 0 <= y, x+width <= ${width}, y+height <= ${height}. ` +
    "No markdown fences, no commentary. High contrast, clean spacing, zero overlapping or clipped text."
  );
}

export interface GenericCompileOptions {
  parentId: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  assetsDir?: string;
}

export function compileGeneric(spec: any, opts: GenericCompileOptions) {
  if (!spec || !Array.isArray(spec.layers) || !spec.layers.length || spec.layers.length > 120) {
    throw Error("Invalid screen spec");
  }
  const bg = typeof spec.bg === "string" ? spec.bg : "#FFFFFF";
  const ops: Array<{ tool: string; params: Record<string, any> }> = [];
  const add = (tool: string, params: Record<string, any>) => ops.push({ tool, params });

  add("create_frame", {
    parentId: opts.parentId,
    name: opts.title,
    x: opts.x,
    y: opts.y,
    width: opts.width,
    height: opts.height,
    fills: solid(bg),
    clipsContent: true,
  });

  for (const layer of spec.layers) {
    if (!Array.isArray(layer)) throw Error("Invalid layer");
    const [kind, name, lx, ly, width, h, a, b, c, d] = layer;
    if (
      typeof name !== "string" ||
      !name ||
      ![lx, ly, width, h].every(Number.isFinite) ||
      Math.min(lx, ly) < 0 ||
      width <= 0 ||
      h <= 0 ||
      lx + width > opts.width + 0.5 ||
      ly + h > opts.height + 0.5
    ) {
      throw Error("Invalid bounds: " + JSON.stringify(layer));
    }

    const common = { parentId: "$0", x: lx, y: ly, width };

    if (
      kind === "text" &&
      layer.length === 9 &&
      ["Regular", "Semi Bold", "Bold"].includes(a) &&
      ["LEFT", "CENTER", "RIGHT"].includes(c)
    ) {
      add("create_text", {
        ...common,
        characters: name,
        fontSize: h,
        fontName: { family: "Inter", style: a },
        textAlignHorizontal: c,
        fills: solid(b),
      });
    } else if (
      kind === "box" &&
      (layer.length === 8 || layer.length === 9 || layer.length === 10) &&
      Number.isFinite(a) &&
      a >= 0
    ) {
      const frameParams: Record<string, any> = {
        ...common,
        name,
        height: h,
        cornerRadius: a,
        fills: solid(b),
      };
      if (layer.length >= 9) {
        frameParams.strokes = solid(c);
        frameParams.strokeAlign = "INSIDE";
        const weight = layer.length === 10 ? d : 1.5;
        if (!Number.isFinite(weight) || weight <= 0) {
          throw Error("Invalid stroke weight: " + JSON.stringify(layer));
        }
        frameParams.strokeWeight = weight;
      }
      add("create_frame", frameParams);
    } else if (kind === "asset" && layer.length === 6 && /^[a-z0-9-]+$/.test(name)) {
      const svgPath = path.join(opts.assetsDir ?? "benchmark/assets", name + ".svg");
      if (!fs.existsSync(svgPath)) throw Error("Unknown asset: " + name);
      add("import_svg", {
        ...common,
        name,
        height: h,
        svg: fs.readFileSync(svgPath, "utf8"),
      });
    } else {
      throw Error("Unsupported layer: " + JSON.stringify(layer));
    }
  }

  return ops;
}
