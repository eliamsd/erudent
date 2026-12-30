import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// Definition of done for the /try guest match UI and the homepage handoff.

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const req = createRequire(import.meta.url);
const CTA_LABEL = "Save your result and get a rank";
const CTA_HREF = "/login?next=/play";

function need(p: string): string {
  const file = join(SRC, p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  return file;
}

let signedInUser: { id: string } | null = null;

const STUBS: Record<string, () => unknown> = {
  "server-only": () => ({}),
  "next/link": () => {
    const { createElement } = req("react");
    return {
      __esModule: true,
      default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
        createElement("a", { href: String(href), ...rest }, children),
    };
  },
  "next/image": () => {
    const { createElement } = req("react");
    return {
      __esModule: true,
      default: ({ src, alt }: Record<string, unknown>) => createElement("img", { src: String(src), alt: String(alt ?? "") }),
    };
  },
  "next/navigation": () => ({
    __esModule: true,
    redirect: (to: string) => {
      throw new Error(`redirect:${to}`);
    },
    useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
    usePathname: () => "/try",
    useSearchParams: () => new URLSearchParams(),
  }),
};

const supabaseServerStub = () => ({
  __esModule: true,
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: signedInUser } }) } }),
});
const actionsStub = () => ({
  __esModule: true,
  start: async () => ({ ok: false, message: "stub" }),
  answer: async () => ({ ok: false, message: "stub" }),
  finish: async () => ({ ok: false, message: "stub" }),
});
const supabaseClientStub = () => ({ __esModule: true, createClient: () => ({}) });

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
    const norm = found.replace(/\\/g, "/");
    if (/\/app\/try\/actions\.ts$/.test(norm)) return actionsStub();
    if (/\/lib\/supabase\/server\.ts$/.test(norm)) return supabaseServerStub();
    if (/\/lib\/supabase\/client\.ts$/.test(norm)) return supabaseClientStub();
    return loadTsx(found);
  };
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}

function toText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

async function renderHome(user: { id: string } | null): Promise<string> {
  signedInUser = user;
  const Home = loadTsx(need("app/page.tsx")).default as () => Promise<unknown>;
  expect(typeof Home).toBe("function");
  const { renderToStaticMarkup } = req("react-dom/server");
  return renderToStaticMarkup(await Home());
}

function hrefOfLink(html: string, label: string): string | null {
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
  for (const [, attrs, inner] of anchors) {
    if (toText(inner) === label) {
      const m = attrs.match(/href="([^"]*)"/);
      return m ? m[1].replace(/&amp;/g, "&") : null;
    }
  }
  return null;
}

function renderResult(props: { score: number; totalMs: number }): string {
  const mod = loadTsx(need("components/GuestMatch.tsx"));
  const view = mod.GuestResultView;
  expect(typeof view, "GuestMatch exports GuestResultView").toBe("function");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  return renderToStaticMarkup(createElement(view, props));
}

describe("homepage Play now", () => {
  test("visitors go to /try", async () => {
    const html = await renderHome(null);
    expect(hrefOfLink(html, "Play now")).toBe("/try");
  });

  test("signed-in players go to /play", async () => {
    const html = await renderHome({ id: "u1" });
    expect(hrefOfLink(html, "Play now")).toBe("/play");
  });
});

describe("guest result screen", () => {
  test("the CTA links to /login?next=/play with the exact label", () => {
    for (const props of [
      { score: 2, totalMs: 83_400 },
      { score: 0, totalMs: 120_000 },
    ]) {
      const html = renderResult(props);
      expect(hrefOfLink(html, CTA_LABEL)).toBe(CTA_HREF);
    }
  });

  test("no rank, Elo or rating text apart from the CTA label", () => {
    for (const props of [
      { score: 3, totalMs: 61_000 },
      { score: 0, totalMs: 120_000 },
    ]) {
      const text = toText(renderResult(props));
      expect(text).toContain(CTA_LABEL);
      const rest = text.split(CTA_LABEL).join(" ");
      expect(rest).not.toMatch(/rank/i);
      expect(rest).not.toMatch(/\belo\b/i);
      expect(rest).not.toMatch(/rating/i);
      expect(rest).not.toMatch(/\b(novice|apprentice|scholar|savant|sage|erudite)\b/i);
    }
  });
});
