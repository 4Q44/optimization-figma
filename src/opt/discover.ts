// Finds "screens" in any Figma file: the most common portrait-sized node group in the scope.
export interface Screen {
  name: string;
  id: string;
  width: number;
  height: number;
  parentId: string;
  label: string;
}

export interface DiscoverOptions {
  scope?: string; // node id or section-name substring; default = whole current page
  size?: string; // "WxH" to force a size instead of auto-detecting
}

const KINDS = new Set(["FRAME", "RECTANGLE", "COMPONENT", "INSTANCE"]);

export function findScreens(page: any, opts: DiscoverOptions = {}): Screen[] {
  const all: Array<{ n: any; parent: any }> = [];
  const walk = (n: any, parent: any, depth: number) => {
    for (const c of n.children ?? []) {
      all.push({ n: c, parent: n });
      if (depth < 3 && c.type === "SECTION") walk(c, n, depth + 1);
    }
  };
  let root = page;
  if (opts.scope) {
    const hit = (function find(n: any): any {
      if (n.id === opts.scope || (n.name && n.type === "SECTION" && n.name.includes(opts.scope))) return n;
      for (const c of n.children ?? []) {
        const r = find(c);
        if (r) return r;
      }
    })(page);
    if (!hit) throw Error("Scope not found: " + opts.scope);
    root = hit;
  }
  walk(root, page, 0);

  const cands = all.filter(({ n }) => KINDS.has(n.type) && n.width > 0 && n.height > n.width);
  const size = (n: any) => `${Math.round(n.width)}x${Math.round(n.height)}`;
  const groups = new Map<string, typeof cands>();
  for (const c of cands) groups.set(size(c.n), [...(groups.get(size(c.n)) ?? []), c]);
  const best = opts.size
    ? groups.get(opts.size)
    : [...groups.values()].sort((a, b) => b.length - a.length)[0];
  if (!best?.length) throw Error("No screen-sized nodes found; pass --size WxH or a scope");

  const used = new Set<string>();
  return best
    .sort((a, b) => a.n.y - b.n.y || a.n.x - b.n.x)
    .map(({ n, parent }) => {
      // Label = TEXT sibling above the node, closest in x (e.g. "S1 · HOME").
      const cx = n.x + n.width / 2;
      const label =
        (parent.children ?? [])
          .filter((t: any) => t.type === "TEXT" && t.characters && t.y < n.y + 1 && t.characters.trim().length > 1)
          .sort((a: any, b: any) => Math.abs(a.x + a.width / 2 - cx) - Math.abs(b.x + b.width / 2 - cx))[0]
          ?.characters ?? "";
      const base = String(n.name || n.id);
      const name = used.has(base) ? `${base} (${n.id})` : base;
      used.add(name);
      return { name, id: n.id, width: n.width, height: n.height, parentId: parent.id ?? page.pageId, label };
    });
}
