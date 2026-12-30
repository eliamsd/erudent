import { afterEach, describe, expect, test, vi } from "vitest";
import { footerLine, getSubjects, isCodeEnabled, siteDescription, siteTitle } from "@/lib/subjects";

afterEach(() => vi.unstubAllEnvs());

function flags(code: string, med: string) {
  vi.stubEnv("NEXT_PUBLIC_FEATURE_CODE", code);
  vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", med);
}

function expectNoMedicineOrPhysics() {
  for (const text of [siteTitle(), siteDescription(), footerLine()]) {
    expect(text).not.toMatch(/medicine|physics/i);
  }
}

describe("subjects", () => {
  test("defaults: only math live", () => {
    flags("", "");
    expect(getSubjects().map((s) => s.id)).toEqual(["math", "code"]);
    expect(getSubjects().filter((s) => s.status === "live").map((s) => s.id)).toEqual(["math"]);
    expect(siteTitle()).toBe("Erudent — ranked math duels");
    expect(footerLine()).toBe("Math first. Code next.");
    expectNoMedicineOrPhysics();
  });

  test("code on, medicine off", () => {
    flags("true", "");
    expect(siteTitle()).toBe("Erudent — ranked math and code duels");
    expect(footerLine()).toBe("Math and code live.");
    expectNoMedicineOrPhysics();
  });

  test("code off, medicine on: same as defaults", () => {
    flags("", "1");
    expect(siteTitle()).toBe("Erudent — ranked math duels");
    expect(footerLine()).toBe("Math first. Code next.");
    expect(siteDescription()).not.toMatch(/code/i);
    expectNoMedicineOrPhysics();
  });

  test("both on: same as code on", () => {
    flags("1", "true");
    expect(siteTitle()).toBe("Erudent — ranked math and code duels");
    expect(footerLine()).toBe("Math and code live.");
    expectNoMedicineOrPhysics();
  });

  test("isCodeEnabled parsing", () => {
    flags(" TRUE ", "");
    expect(isCodeEnabled()).toBe(true);
    flags("yes", "");
    expect(isCodeEnabled()).toBe(false);
  });
});
