import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as s from "@/lib/subjects";

const root = fileURLToPath(new URL("../../", import.meta.url));
const pagePath = `${root}src/app/page.tsx`;
const subjectsPath = `${root}src/lib/subjects.ts`;

afterEach(() => vi.unstubAllEnvs());

function flags(code: string, med: string) {
  vi.stubEnv("NEXT_PUBLIC_FEATURE_CODE", code);
  vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", med);
}

const matrix: [string, string][] = [
  ["", ""],
  ["true", ""],
  ["", "true"],
  ["1", "1"],
];

describe("homepage subjects: Math and Code only", () => {
  test.each(matrix)("code=%j medicine=%j: only math and code", (code, med) => {
    flags(code, med);
    const list = s.getSubjects();
    expect(list.map((x) => x.id)).toEqual(["math", "code"]);
    expect(list.map((x) => x.name)).toEqual(["Math", "Code"]);
    expect(list[0].status).toBe("live");
    expect(list[1].status).toBe(code ? "live" : "soon");
  });

  test.each(matrix)("code=%j medicine=%j: no medicine or physics text", (code, med) => {
    flags(code, med);
    const cards = s
      .getSubjects()
      .map((x) => `${x.name} ${x.status === "live" ? "Live" : "Coming soon"}`)
      .join(" ");
    for (const text of [s.siteTitle(), s.siteDescription(), s.footerLine(), cards]) {
      expect(text).not.toMatch(/medicine|physics/i);
    }
  });

  test("footer and title copy", () => {
    flags("", "");
    expect(s.footerLine()).toBe("Math first. Code next.");
    expect(s.siteTitle()).toBe("Erudent — ranked math duels");
    flags("", "true");
    expect(s.footerLine()).toBe("Math first. Code next.");
    expect(s.siteTitle()).toBe("Erudent — ranked math duels");
    flags("true", "true");
    expect(s.footerLine()).toBe("Math and code live.");
    expect(s.siteTitle()).toBe("Erudent — ranked math and code duels");
  });

  test("page.tsx: two-column grid from md, stacked on phones, no medicine/physics", () => {
    const src = readFileSync(pagePath, "utf8");
    expect(src).toContain("grid-cols-1");
    expect(src).toContain("md:grid-cols-2");
    expect(src).not.toMatch(/md:grid-cols-[3-9]/);
    expect(src).not.toMatch(/medicine|physics/i);
    expect(src).toContain("getSubjects");
    expect(src).toContain("footerLine");
  });

  test("subjects module no longer lists medicine or physics", () => {
    const src = readFileSync(subjectsPath, "utf8");
    expect(src).not.toMatch(/"Medicine"|"Physics"/);
  });
});
