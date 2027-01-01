import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { normalizeTheme, THEMES } from "@/lib/preferences";

// Contrast checks for every theme in tokens.css, and the legacy theme-id mapping (#699).

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

const IDS = ["black", "slate", "moss", "clay", "plum", "paper"] as const;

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

/** :root blocks first, then the blocks that name this theme (grouped selectors included). */
function themeVars(id: string): Map<string, string> {
  const all = blocks();
  const vars = new Map<string, string>();
  for (const b of all) if (b.selectors.includes(":root")) for (const [k, v] of b.vars) vars.set(k, v);
  for (const b of all) if (b.selectors.includes(`[data-theme=${id}]`)) for (const [k, v] of b.vars) vars.set(k, v);
  return vars;
}

function lum(hex: string): number {
  let h = hex.replace("#", "").toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  expect(h, `${hex} should be a hex color`).toMatch(/^[0-9a-f]{6}$/);
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("theme contrast (WCAG AA, 4.5:1)", () => {
  for (const id of IDS) {
    test(`${id}: text, muted text and danger text on bg and surface`, () => {
      const v = themeVars(id);
      for (const fg of ["--text", "--text-muted", "--danger-text"]) {
        for (const bg of ["--bg", "--surface"]) {
          expect(v.get(fg), `${id} ${fg}`).toBeDefined();
          expect(v.get(bg), `${id} ${bg}`).toBeDefined();
          expect(ratio(v.get(fg)!, v.get(bg)!), `${id} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  test("THEMES swatches match tokens.css", () => {
    expect(THEMES.map((t) => t.id)).toEqual([...IDS]);
    for (const t of THEMES) {
      const v = themeVars(t.id);
      expect(t.swatch.bg, `${t.id} bg`).toBe(v.get("--bg"));
      expect(t.swatch.surface, `${t.id} surface`).toBe(v.get("--surface"));
      expect(t.swatch.accent, `${t.id} accent`).toBe(v.get("--accent"));
    }
  });
});

describe("normalizeTheme", () => {
  test("maps legacy dark/light to black/paper", () => {
    expect(normalizeTheme("dark")).toBe("black");
    expect(normalizeTheme("light")).toBe("paper");
  });

  test("keeps system and the six ids", () => {
    expect(normalizeTheme("system")).toBe("system");
    for (const id of IDS) expect(normalizeTheme(id)).toBe(id);
  });

  test("refuses unknown values", () => {
    const bad: unknown[] = [
      "",
      "Black",
      "PAPER",
      " black",
      "black ",
      "x",
      "constructor",
      "__proto__",
      "toString",
      "hasOwnProperty",
      null,
      undefined,
      0,
      5,
      true,
      {},
      ["black"],
    ];
    for (const v of bad) expect(normalizeTheme(v), String(JSON.stringify(v) ?? v)).toBeNull();
  });
});
