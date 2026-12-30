import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const modPath = `${root}src/lib/subjects.ts`;
const pagePath = `${root}src/app/page.tsx`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let s: any = {};

beforeAll(async () => {
  if (existsSync(modPath)) s = await import("@/lib/subjects");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function flags(code: string, med: string) {
  vi.stubEnv("NEXT_PUBLIC_FEATURE_CODE", code);
  vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", med);
}

const statuses = () =>
  Object.fromEntries((s.getSubjects() as { id: string; status: string }[]).map((x) => [x.id, x.status]));

describe("subjects module", () => {
  test("src/lib/subjects.ts exists and reads NEXT_PUBLIC_FEATURE_CODE literally", () => {
    expect(existsSync(modPath)).toBe(true);
    expect(readFileSync(modPath, "utf8")).toContain("process.env.NEXT_PUBLIC_FEATURE_CODE");
  });

  test("four subjects in order with names", () => {
    flags("", "");
    expect(typeof s.getSubjects).toBe("function");
    const list = s.getSubjects() as { id: string; name: string }[];
    expect(list.map((x) => x.id)).toEqual(["math", "code", "medicine", "physics"]);
    expect(list.map((x) => x.name)).toEqual(["Math", "Code", "Medicine", "Physics"]);
  });

  test.each([
    ["", "", { math: "live", code: "soon", medicine: "soon", physics: "soon" }],
    ["true", "", { math: "live", code: "live", medicine: "soon", physics: "soon" }],
    ["", "1", { math: "live", code: "soon", medicine: "live", physics: "soon" }],
    ["1", "true", { math: "live", code: "live", medicine: "live", physics: "soon" }],
  ])("code=%j medicine=%j", (code, med, expected) => {
    flags(code, med);
    expect(typeof s.getSubjects).toBe("function");
    expect(statuses()).toEqual(expected);
  });

  test("code flag parsing matches the medicine flag", () => {
    expect(typeof s.isCodeEnabled).toBe("function");
    for (const v of ["true", "1", " TRUE "]) {
      flags(v, "");
      expect(s.isCodeEnabled()).toBe(true);
    }
    for (const v of ["", "false", "0", "yes"]) {
      flags(v, "");
      expect(s.isCodeEnabled()).toBe(false);
    }
  });
});

describe("metadata and footer from live subjects", () => {
  test("title: math only keeps the current title", () => {
    flags("", "");
    expect(typeof s.siteTitle).toBe("function");
    expect(s.siteTitle()).toBe("Erudent — ranked math duels");
  });

  test("title and description name live subjects only", () => {
    flags("true", "");
    expect(s.siteTitle().toLowerCase()).toContain("code");
    expect(s.siteTitle().toLowerCase()).not.toContain("medicine");
    expect(s.siteDescription().toLowerCase()).toContain("code");
    expect(s.siteDescription().toLowerCase()).not.toContain("medicine");

    flags("true", "true");
    const t = s.siteTitle().toLowerCase();
    expect(s.siteTitle().startsWith("Erudent")).toBe(true);
    for (const n of ["math", "code", "medicine"]) expect(t).toContain(n);
    expect(t).not.toContain("physics");
    const d = s.siteDescription().toLowerCase();
    for (const n of ["math", "code", "medicine"]) expect(d).toContain(n);
    expect(d).not.toContain("physics");

    flags("", "");
    expect(s.siteDescription().toLowerCase()).toContain("math");
    expect(s.siteDescription().toLowerCase()).not.toContain("code");
  });

  test("footer line follows the flags", () => {
    expect(typeof s.footerLine).toBe("function");
    flags("", "");
    const off = s.footerLine() as string;
    expect(off.toLowerCase()).toContain("math");
    flags("true", "true");
    const on = s.footerLine() as string;
    for (const n of ["math", "code", "medicine", "physics"]) expect(on.toLowerCase()).toContain(n);
    expect(on).not.toBe(off);
  });
});

describe("homepage", () => {
  test("uses subjects for metadata, footer and a subjects section; hero kept", () => {
    const src = readFileSync(pagePath, "utf8");
    expect(src).toContain("@/lib/subjects");
    for (const fn of ["getSubjects", "siteTitle", "siteDescription", "footerLine"]) expect(src).toContain(fn);
    expect(src).not.toContain("Math first. Code, medicine and physics next.");
    expect(src).not.toContain('title: "Erudent — ranked math duels"');
    expect(src).toContain("Coming soon");
    expect(src).toContain("mountain-hero-red.jpg");
    expect(src).toContain("Rank among the sharpest minds.");
    expect(src).toContain("Play now");
  });
});
