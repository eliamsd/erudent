import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for #683: landing and sign-in use the red mountain image; MatchRoom keeps the old one.

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("red mountain hero", () => {
  test("landing page uses /images/mountain-hero-red.jpg and not the old photo", () => {
    const src = read("src/app/page.tsx");
    expect(src).toContain("/images/mountain-hero-red.jpg");
    expect(src).not.toContain("/images/mountain-hero.jpg");
  });

  test("AuthShell (sign-in frame) uses /images/mountain-hero-red.jpg and not the old photo", () => {
    const src = read("src/components/AuthShell.tsx");
    expect(src).toContain("/images/mountain-hero-red.jpg");
    expect(src).not.toContain("/images/mountain-hero.jpg");
  });

  test("MatchRoom and the original photo are untouched", () => {
    expect(read("src/components/MatchRoom.tsx")).toContain("/images/mountain-hero.jpg");
    expect(existsSync(join(ROOT, "public/images/mountain-hero.jpg"))).toBe(true);
  });

  test("copy, dark theme and the dark pool behind the text are kept", () => {
    const page = read("src/app/page.tsx");
    expect(page).toContain("Rank among the sharpest minds.");
    expect(page).toContain("Timed 1v1 duels on competition problems. One global rank.");
    expect(page).toContain("Play now");
    expect(page).toContain('data-theme="dark"');
    expect(page).toMatch(/radial-gradient\(closest-side,rgba\(11,11,13,/);
    const shell = read("src/components/AuthShell.tsx");
    expect(shell).toContain('data-theme="dark"');
    expect(shell).toMatch(/radial-gradient\(closest-side,rgba\(11,11,13,/);
  });
});
