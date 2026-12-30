import { afterEach, describe, expect, test, vi } from "vitest";
import { footerLine, getSubjects, isCodeEnabled, siteDescription, siteTitle } from "@/lib/subjects";

afterEach(() => vi.unstubAllEnvs());

function flags(code: string, med: string) {
  vi.stubEnv("NEXT_PUBLIC_FEATURE_CODE", code);
  vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", med);
}

describe("subjects", () => {
  test("defaults: only math live", () => {
    flags("", "");
    expect(getSubjects().filter((s) => s.status === "live").map((s) => s.id)).toEqual(["math"]);
    expect(siteTitle()).toBe("Erudent — ranked math duels");
    expect(footerLine()).toBe("Math first. Code, medicine and physics next.");
  });

  test("code on, medicine off", () => {
    flags("true", "");
    expect(siteTitle()).toBe("Erudent — ranked math and code duels");
    expect(siteDescription()).not.toMatch(/medicine|physics/i);
    expect(footerLine()).toBe("Math and code live. Medicine and physics next.");
  });

  test("code off, medicine on", () => {
    flags("", "1");
    expect(siteTitle()).toBe("Erudent — ranked math and medicine duels");
    expect(siteDescription()).not.toMatch(/code|physics/i);
  });

  test("both on", () => {
    flags("1", "true");
    expect(siteTitle()).toBe("Erudent — ranked math, code and medicine duels");
    expect(footerLine()).toBe("Math, code and medicine live. Physics next.");
    expect(siteDescription()).not.toMatch(/physics/i);
  });

  test("isCodeEnabled parsing", () => {
    flags(" TRUE ", "");
    expect(isCodeEnabled()).toBe(true);
    flags("yes", "");
    expect(isCodeEnabled()).toBe(false);
  });
});
