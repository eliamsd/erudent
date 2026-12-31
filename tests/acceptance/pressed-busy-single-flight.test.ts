import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as ui from "@/components/ui";

// Definition of done: pressed and busy button styles, a single-flight helper, applied to the play-area buttons.

const ROOT = join(__dirname, "../..");
const HELPER = join(ROOT, "src/lib/single-flight.ts");

type SF = { run: (...a: unknown[]) => Promise<unknown>; isBusy: () => boolean };

async function helper() {
  expect(existsSync(HELPER), "src/lib/single-flight.ts should exist").toBe(true);
  return (await import("@/lib/single-flight")) as Record<string, unknown>;
}

function deferred() {
  let resolve!: (v: string) => void;
  const promise = new Promise<string>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("singleFlight", () => {
  test("a double tap sends one request; busy is on while it runs", async () => {
    const mod = await helper();
    expect(typeof mod.singleFlight).toBe("function");
    expect(typeof mod.useSingleFlight).toBe("function");
    let calls = 0;
    const d = deferred();
    const sf = (mod.singleFlight as (fn: () => Promise<string>) => SF)(() => {
      calls++;
      return d.promise;
    });
    expect(sf.isBusy()).toBe(false);
    const p1 = sf.run();
    const p2 = sf.run();
    expect(calls).toBe(1);
    expect(sf.isBusy()).toBe(true);
    d.resolve("ok");
    await expect(p1).resolves.toBe("ok");
    await p2;
    expect(sf.isBusy()).toBe(false);
  });

  test("a call after it settles runs again", async () => {
    const mod = await helper();
    let calls = 0;
    const sf = (mod.singleFlight as (fn: () => Promise<number>) => SF)(async () => ++calls);
    await sf.run();
    await sf.run();
    expect(calls).toBe(2);
  });

  test("a rejection reaches the caller and clears busy", async () => {
    const mod = await helper();
    let calls = 0;
    const sf = (mod.singleFlight as (fn: () => Promise<never>) => SF)(async () => {
      calls++;
      throw new Error("boom");
    });
    await expect(sf.run()).rejects.toThrow("boom");
    expect(sf.isBusy()).toBe(false);
    await expect(sf.run()).rejects.toThrow("boom");
    expect(calls).toBe(2);
  });

  test("tests/single-flight.test.ts exists", () => {
    expect(existsSync(join(ROOT, "tests/single-flight.test.ts"))).toBe(true);
  });
});

describe("shared button classes", () => {
  const mod = ui as Record<string, unknown>;
  test("pressable has an instant active: state and an aria-busy: style, no spinner", () => {
    const p = mod.pressable as string;
    expect(typeof p, "ui.ts exports pressable").toBe("string");
    const cls = p.split(/\s+/);
    expect(cls.some((c) => c.startsWith("active:"))).toBe(true);
    expect(cls.some((c) => c.startsWith("aria-busy:"))).toBe(true);
    expect(p).not.toMatch(/transition|animate-spin/);
  });

  test("button (so primary and secondary) and quiet include it", () => {
    const p = mod.pressable as string;
    expect(typeof p, "ui.ts exports pressable").toBe("string");
    for (const name of ["button", "buttonPrimary", "buttonSecondary", "quiet"]) {
      expect(String(mod[name]), name).toContain(p);
    }
    expect(readFileSync(join(ROOT, "src/components/ui.ts"), "utf8")).not.toMatch(/animate-spin/);
  });
});

describe("play-area buttons", () => {
  const lobby = readFileSync(join(ROOT, "src/components/Lobby.tsx"), "utf8");
  const friend = readFileSync(join(ROOT, "src/lib/useFriendGame.ts"), "utf8");

  test("Lobby guards its actions, shows busy state and 'Finding match'", () => {
    expect(lobby).toMatch(/from\s+["']@\/lib\/single-flight["']/);
    expect(lobby).toMatch(/useSingleFlight\(/);
    expect(lobby).toContain("Finding match");
    expect(lobby).toContain("Find match");
    expect(lobby).toContain("Create a game");
    expect((lobby.match(/aria-busy=/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(lobby).toMatch(/pressable/);
    expect(lobby).toMatch(/from\s+["']@\/components\/ui["']/);
  });

  test("useFriendGame guards createFriend with the single-flight helper", () => {
    expect(friend).toMatch(/from\s+["'](@\/lib|\.)\/single-flight["']/);
    expect(friend).toMatch(/creating/);
  });
});
