import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// Definition of done: a flat Skeleton block plus loading.tsx for the main routes, in the real page shell.

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const TESTS = fileURLToPath(new URL("..", import.meta.url));
const req = createRequire(import.meta.url);

function need(p: string): string {
  const file = join(SRC, p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  return file;
}

const STUBS: Record<string, () => unknown> = {
  "server-only": () => ({}),
  "next/link": () => {
    const { createElement } = req("react");
    return {
      __esModule: true,
      default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) => createElement("a", { href: String(href), ...rest }, children),
    };
  },
  "next/image": () => {
    const { createElement } = req("react");
    return { __esModule: true, default: ({ src, alt }: Record<string, unknown>) => createElement("img", { src: String(src), alt: String(alt ?? "") }) };
  },
  "@/lib/supabase/server": () => ({
    __esModule: true,
    createClient: async () => {
      throw new Error("loading.tsx must not call Supabase");
    },
  }),
  "@/components/EarlyAccess": () => ({ __esModule: true, ENTER_CODE_ANCHOR: "early-access", ENTER_CODE_EVENT: "erudent:enter-code" }),
};

const cache = new Map<string, Record<string, unknown>>();
function loadTsx(file: string): Record<string, unknown> {
  const hit = cache.get(file);
  if (hit) return hit;
  const mod = { exports: {} as Record<string, unknown> };
  cache.set(file, mod.exports);
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const localRequire = (id: string): unknown => {
    if (STUBS[id]) return STUBS[id]();
    const base = id.startsWith("@/") ? join(SRC, id.slice(2)) : id.startsWith(".") ? join(dirname(file), id) : null;
    if (base === null) return req(id);
    const found = [base, `${base}.ts`, `${base}.tsx`].find((f) => existsSync(f) && statSync(f).isFile());
    if (!found) throw new Error(`can't resolve ${id}`);
    return loadTsx(found);
  };
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}

async function render(file: string, props: Record<string, unknown> = {}): Promise<string> {
  const mod = loadTsx(file);
  const comp = (mod.default ?? mod.Skeleton) as (p: Record<string, unknown>) => unknown;
  expect(typeof comp, `${file} default export`).toBe("function");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  return renderToStaticMarkup(createElement(comp, props));
}

const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
const classes = (html: string) => (html.match(/class="([^"]*)"/g) ?? []).flatMap((m) => m.slice(7, -1).split(/\s+/)).filter(Boolean);

describe("Skeleton", () => {
  test("one flat aria-hidden block in surface tokens that takes a className", async () => {
    const html = await render(need("components/Skeleton.tsx"), { className: "h-10 w-20" });
    expect(html.startsWith("<div"), html).toBe(true);
    expect(html).toContain('aria-hidden="true"');
    const cls = classes(html);
    expect(cls).toContain("h-10");
    expect(cls).toContain("w-20");
    expect(cls.some((c) => c === "bg-surface" || c === "bg-surface-raised"), cls.join(" ")).toBe(true);
  });

  test("the fade only runs under motion-safe", async () => {
    const cls = classes(await render(need("components/Skeleton.tsx"), { className: "h-4" }));
    expect(cls.some((c) => c.startsWith("motion-safe:animate-")), cls.join(" ")).toBe(true);
    expect(cls.filter((c) => c.startsWith("animate-"))).toEqual([]);
  });

  test("no hardcoded colors, gradient, glow, shadow or shimmer", () => {
    const src = readFileSync(need("components/Skeleton.tsx"), "utf8");
    expect(src).not.toMatch(COLOR);
    expect(src).not.toMatch(/gradient|shimmer|glow|shadow|blur/i);
    expect(src).not.toMatch(/^\s*["']use client["']/m);
  });
});

const ROUTES = [
  { path: "app/play/loading.tsx", maxW: "max-w-[1280px]", current: "/play" },
  { path: "app/practice/loading.tsx", maxW: "max-w-[1240px]" },
  { path: "app/sprint/loading.tsx", maxW: "max-w-[1240px]" },
  { path: "app/rankings/loading.tsx", maxW: "max-w-[1200px]", current: "/rankings" },
  { path: "app/settings/loading.tsx", maxW: "max-w-[960px]", current: "/settings" },
  { path: "app/u/[username]/loading.tsx", maxW: "max-w-[1200px]" },
] as const;

describe("loading.tsx per route", () => {
  for (const r of ROUTES) {
    test(`${r.path}: static header, page shell, skeleton blocks, footer`, async () => {
      const file = need(r.path);
      const src = readFileSync(file, "utf8");
      expect(src).not.toMatch(/requirePlayer|@\/lib\/supabase|createClient|@\/lib\/session/);
      expect(src).not.toMatch(/import\s+SiteHeader\b/);
      expect(src).toMatch(/SiteHeaderView/);
      expect(src).toMatch(/@\/components\/Skeleton/);
      expect(src).not.toMatch(/export\s+default\s+async/);
      expect(src).not.toMatch(COLOR);

      const html = await render(file);
      expect(html).toMatch(/<header\b/);
      expect(html).toMatch(/<footer\b/);
      const cls = classes(html);
      expect(cls).toContain("min-h-screen");
      expect(cls).toContain("bg-bg");
      expect(cls, `${r.path} uses the page's ${r.maxW} container`).toContain(r.maxW);
      const blocks = cls.filter((c) => c.startsWith("motion-safe:animate-")).length;
      expect(blocks, `${r.path} skeleton blocks`).toBeGreaterThanOrEqual(3);
      if ("current" in r) {
        const a = (html.match(/<a\b[^>]*>/g) ?? []).find((t) => t.includes(`href="${r.current}"`));
        expect(a, `header link ${r.current}`).toContain('aria-current="page"');
      }
    });
  }
});

describe("suite stays green", () => {
  test("amc10 check no longer expects decimals to be rejected (#711 accepts them)", () => {
    const src = readFileSync(join(TESTS, "math-amc10-check.test.ts"), "utf8");
    expect(src).not.toMatch(/normalizeAnswer\("0\.75"\)\)\.toBeNull\(\)/);
  });
});
