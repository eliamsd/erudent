import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as prefs from "@/lib/preferences";

// Definition of done for #699: six theme token sets, --danger-text, normalizeTheme/THEMES, and the no-flash script.

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

const IDS = ["black", "slate", "moss", "clay", "plum", "paper"] as const;
const NEW_DARK = ["slate", "moss", "clay", "plum"] as const;
const BASE_KEYS = ["--bg", "--surface", "--surface-raised", "--line", "--text", "--text-muted", "--accent"];

type Prefs = {
  normalizeTheme?: (v: unknown) => string | null;
  THEMES?: readonly { id: string; label: string; swatch: { bg: string; surface: string; accent: string } }[];
  applyTheme?: (c: string) => void;
};
const p = prefs as unknown as Prefs;

type Block = { selectors: string[]; vars: Map<string, string> };

function blocks(): Block[] {
  const css = readFileSync(root("src/app/tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Block[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((s) => s.replace(/\s+/g, "").replace(/["']/g, ""));
    const vars = new Map<string, string>();
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars.set(d[1], d[2].trim().toLowerCase());
    out.push({ selectors, vars });
  }
  return out;
}

const matches = (b: Block, id: string) => b.selectors.some((s) => s.endsWith(`[data-theme=${id}]`));
const isRoot = (b: Block) => b.selectors.includes(":root");

function themeVars(id: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const b of blocks()) if (isRoot(b) || matches(b, id)) for (const [k, v] of b.vars) vars.set(k, v);
  return vars;
}

function lum(hex: string): number {
  let h = hex.replace("#", "").toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  expect(h, `${hex} should be a 6-digit hex`).toMatch(/^[0-9a-f]{6}$/);
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("tokens.css themes", () => {
  test("every theme id has a selector; legacy dark/light still match", () => {
    const all = blocks();
    for (const id of IDS) expect(all.some((b) => matches(b, id)), `[data-theme="${id}"] block`).toBe(true);
    expect(all.some((b) => isRoot(b) && matches(b, "black") && matches(b, "dark")), ":root, black, dark grouped").toBe(true);
    expect(all.some((b) => matches(b, "paper") && matches(b, "light")), "paper, light grouped").toBe(true);
  });

  test("new dark themes override only the base surface tokens", () => {
    for (const id of NEW_DARK) {
      const own = blocks().filter((b) => matches(b, id) && !isRoot(b));
      expect(own.length, `${id} block`).toBeGreaterThan(0);
      const keys = new Set(own.flatMap((b) => [...b.vars.keys()]));
      for (const k of BASE_KEYS) expect(keys.has(k), `${id} sets ${k}`).toBe(true);
      for (const k of keys) expect([...BASE_KEYS, "--danger-text"], `${id} must not override ${k}`).toContain(k);
    }
  });

  test("new dark themes inherit the dark rank colors, rival, streak, on-accent and lift", () => {
    const black = themeVars("black");
    for (const id of NEW_DARK) {
      const v = themeVars(id);
      for (const k of ["--rival", "--streak", "--on-accent", "--lift", "--rank-1", "--rank-6", "--rank-3-text"]) {
        expect(v.get(k), `${id} ${k}`).toBe(black.get(k));
      }
    }
    expect(themeVars("paper").get("--rival")).toBe("#2b48c4");
  });

  test("Black and Paper keep today's values; every theme has a distinct background", () => {
    expect(themeVars("black").get("--bg")).toBe("#0b0b0d");
    expect(themeVars("paper").get("--bg")).toBe("#f4f1ea");
    const bgs = IDS.map((id) => themeVars(id).get("--bg"));
    expect(new Set(bgs).size).toBe(IDS.length);
  });

  test("text and muted text reach 4.5:1 on bg and surface in every theme", () => {
    for (const id of IDS) {
      const v = themeVars(id);
      for (const fg of ["--text", "--text-muted"]) {
        for (const bg of ["--bg", "--surface"]) {
          expect(ratio(v.get(fg)!, v.get(bg)!), `${id} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  test("--danger-text: #ff6a5c on dark themes, #b71f15 on Paper, 4.5:1 everywhere", () => {
    for (const id of ["black", ...NEW_DARK]) expect(themeVars(id).get("--danger-text"), id).toBe("#ff6a5c");
    expect(themeVars("paper").get("--danger-text")).toBe("#b71f15");
    for (const id of IDS) {
      const v = themeVars(id);
      for (const bg of ["--bg", "--surface"]) {
        expect(ratio(v.get("--danger-text")!, v.get(bg)!), `${id} danger on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("no gradients in tokens", () => {
    expect(readFileSync(root("src/app/tokens.css"), "utf8").toLowerCase()).not.toContain("gradient");
  });
});

describe("preferences", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("normalizeTheme maps legacy values and keeps known ids", () => {
    expect(typeof p.normalizeTheme).toBe("function");
    const n = p.normalizeTheme!;
    expect(n("dark")).toBe("black");
    expect(n("light")).toBe("paper");
    expect(n("system")).toBe("system");
    for (const id of IDS) expect(n(id)).toBe(id);
  });

  test("normalizeTheme refuses unknown values", () => {
    expect(typeof p.normalizeTheme).toBe("function");
    const n = p.normalizeTheme!;
    for (const bad of ["", "Black", " black", "x", "constructor", "__proto__", "toString", null, undefined, 5, {}, ["black"]]) {
      expect(n(bad), JSON.stringify(bad) ?? String(bad)).toBeNull();
    }
  });

  test("THEMES lists the six themes with swatches that match tokens.css", () => {
    expect(Array.isArray(p.THEMES)).toBe(true);
    const themes = p.THEMES!;
    expect(themes.map((t) => t.id)).toEqual([...IDS]);
    expect(themes.map((t) => t.label)).toEqual(["Black", "Slate", "Moss", "Clay", "Plum", "Paper"]);
    for (const t of themes) {
      const v = themeVars(t.id);
      expect(t.swatch.bg.toLowerCase(), `${t.id} bg`).toBe(v.get("--bg"));
      expect(t.swatch.surface.toLowerCase(), `${t.id} surface`).toBe(v.get("--surface"));
      expect(t.swatch.accent.toLowerCase(), `${t.id} accent`).toBe(v.get("--accent"));
    }
  });

  test("applyTheme sets the theme id and resolves system to black or paper", () => {
    const dataset: Record<string, string> = {};
    let light = false;
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("matchMedia", () => ({ matches: light }));
    p.applyTheme!("slate");
    expect(dataset.theme).toBe("slate");
    p.applyTheme!("system");
    expect(dataset.theme).toBe("black");
    light = true;
    p.applyTheme!("system");
    expect(dataset.theme).toBe("paper");
  });

  test("tests/themes.test.ts exists", () => {
    expect(existsSync(root("tests/themes.test.ts"))).toBe(true);
  });
});

describe("no-flash theme script in layout.tsx", () => {
  const layoutSrc = () => readFileSync(root("src/app/layout.tsx"), "utf8");

  function run(saved: string | null | Error, prefersLight: boolean): string | undefined {
    const m = layoutSrc().match(/themeScript\s*=\s*`([^`]*)`/);
    expect(m, "themeScript should stay an inline template string").not.toBeNull();
    expect(m![1]).not.toContain("${");
    const dataset: Record<string, string> = {};
    const documentElement = {
      dataset,
      setAttribute: (k: string, v: string) => {
        if (k === "data-theme") dataset.theme = v;
      },
    };
    const storage = {
      getItem: () => {
        if (saved instanceof Error) throw saved;
        return saved;
      },
    };
    const mm = () => ({ matches: prefersLight, addEventListener() {}, addListener() {} });
    const noop = () => {};
    const win = { localStorage: storage, matchMedia: mm, addEventListener: noop, document: { documentElement } };
    // eslint-disable-next-line no-new-func
    const fn = new Function("localStorage", "matchMedia", "document", "addEventListener", "window", m![1]);
    expect(() => fn(storage, mm, { documentElement }, noop, win)).not.toThrow();
    return dataset.theme;
  }

  test("maps legacy values before first paint", () => {
    expect(run("dark", true)).toBe("black");
    expect(run("light", false)).toBe("paper");
  });

  test("keeps saved theme ids", () => {
    expect(run("moss", true)).toBe("moss");
    expect(run("paper", false)).toBe("paper");
    expect(run("black", true)).toBe("black");
  });

  test("no or unknown saved value follows the device", () => {
    expect(run(null, true)).toBe("paper");
    expect(run(null, false)).toBe("black");
    expect(run("bogus", true)).toBe("paper");
  });

  test("blocked storage still sets a theme without throwing", () => {
    expect(run(new Error("SecurityError"), false)).toBe("black");
  });

  test("server-rendered <html> keeps the legacy dark default (grouped with black)", () => {
    expect(layoutSrc()).toMatch(/<html[^>]*data-theme="dark"/);
  });
});
