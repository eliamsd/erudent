import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Definition of done: Next's nested PostCSS is overridden to a patched 8.x, with nothing else moved.

const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides?: Record<string, unknown>;
};

const parse = (v: string) => v.split(".").map(Number);
const atLeast = (v: string, min: string) => {
  const [a, b] = [parse(v), parse(min)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

describe("postcss override", () => {
  test("overrides pins next's postcss to an exact patched 8.x version", () => {
    const next = pkg.overrides?.next as Record<string, unknown> | undefined;
    expect(next, 'package.json has overrides.next').toBeTypeOf("object");
    const v = String(next?.postcss);
    expect(v).toMatch(/^8\.\d+\.\d+$/);
    expect(atLeast(v, "8.5.32"), `${v} >= 8.5.32`).toBe(true);
  });

  test("stays on Next 15 and leaves other pins alone", () => {
    expect(pkg.dependencies.next).toMatch(/^15\./);
    expect(pkg.devDependencies["eslint-config-next"]).toMatch(/^15\./);
    expect(pkg.devDependencies["@playwright/test"]).toBe("1.58.2");
    expect(pkg.dependencies.postcss).toBeUndefined();
    expect(pkg.devDependencies.postcss).toBeUndefined();
  });
});
