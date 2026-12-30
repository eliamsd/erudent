import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const src = readFileSync(fileURLToPath(new URL("../../scripts/setup-local.mjs", import.meta.url)), "utf8").replace(/\r\n/g, "\n");

describe("local setup seeds a ghost run", () => {
  test("creates a third local ghost user", () => {
    expect(src).toMatch(/["']ghost["']/);
    expect(src).toMatch(/\[\s*"alice",\s*"bob",\s*"ghost"\s*\]/);
  });

  test("writes a finished ranked match with players, questions and submissions", () => {
    for (const table of ["matches", "match_players", "match_questions", "submissions"]) {
      expect(src, table).toMatch(new RegExp("from\\(\\s*[\"']" + table + "[\"']\\s*\\)"));
    }
    expect(src).toMatch(/mode:\s*["']ranked["']/);
    expect(src).toMatch(/status:\s*["']finished["']/);
    expect(src).toMatch(/elo_before:\s*900/);
  });

  test("ghost writes happen after the local-only guard", () => {
    const guard = src.indexOf("Local Supabase only.");
    const write = src.search(/from\(\s*["']matches["']\s*\)/);
    expect(guard).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(guard);
  });

  test("keeps the 12-per-tier question seed", () => {
    expect(src).toMatch(/i <= 12/);
    expect(src).toMatch(/tier <= 6/);
  });

  test("final log line mentions the ghost run", () => {
    const logs = src.match(/console\.log\([^\n]*\)/g) ?? [];
    expect(logs.some((l) => /ghost/i.test(l) && /144/.test(l))).toBe(true);
  });
});
