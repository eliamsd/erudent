import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for JudgeClient + UnavailableJudge default.

const path = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const FILE = path("src/lib/code-judge.ts");

type Result = { status: string; reason?: string; [k: string]: unknown };
type Judge = { judge: (req: unknown) => Promise<Result> };
type Mod = {
  UnavailableJudge: new () => Judge;
  defaultJudge: Judge;
  getJudge: () => Judge;
  [k: string]: unknown;
};

async function load(): Promise<Mod> {
  expect(existsSync(FILE), "src/lib/code-judge.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ FILE)) as Mod;
  expect(typeof mod.UnavailableJudge, "UnavailableJudge export").toBe("function");
  expect(typeof mod.getJudge, "getJudge export").toBe("function");
  expect(mod.defaultJudge, "defaultJudge export").toBeDefined();
  return mod;
}

const weirdInputs: unknown[] = [
  { language: "python", source: "print(1)" },
  { language: "cpp", source: "int main(){}", stdin: "1 2\n", timeLimitMs: 1000 },
  { language: "brainfuck", source: "" },
  { language: "python", source: "x".repeat(2_000_000) },
  { language: "js", source: "process.exit(1)", timeLimitMs: -5 },
  { language: "js", source: "while(true){}", timeLimitMs: Number.NaN },
  { language: "python", source: null },
  { language: "python", source: undefined },
  {},
  null,
  undefined,
];

describe("UnavailableJudge", () => {
  test("always resolves an unavailable result with a reason", async () => {
    const { UnavailableJudge } = await load();
    const j = new UnavailableJudge();
    const r = await j.judge({ language: "python", source: "print(1)" });
    expect(r.status).toBe("unavailable");
    expect(typeof r.reason).toBe("string");
    expect((r.reason as string).length).toBeGreaterThan(0);
  });

  test("never throws or rejects for odd or missing input, and the result is identical", async () => {
    const { UnavailableJudge } = await load();
    const j = new UnavailableJudge();
    const first = await j.judge({ language: "python", source: "print(1)" });
    for (const input of weirdInputs) {
      let p: Promise<Result> | undefined;
      expect(() => {
        p = j.judge(input);
      }).not.toThrow();
      expect(p).toBeInstanceOf(Promise);
      const r = await p!;
      expect(r).toEqual(first);
    }
  });

  test("does not read or mutate its input", async () => {
    const { UnavailableJudge } = await load();
    const j = new UnavailableJudge();
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error("input was read");
        },
        has() {
          throw new Error("input was read");
        },
        ownKeys() {
          throw new Error("input was read");
        },
        set() {
          throw new Error("input was mutated");
        },
      },
    );
    const r = await j.judge(trap);
    expect(r.status).toBe("unavailable");
    const req = Object.freeze({ language: "python", source: "print(1)", stdin: "" });
    await j.judge(req);
    expect(req).toEqual({ language: "python", source: "print(1)", stdin: "" });
  });

  test("a caller mutating a result cannot change later results", async () => {
    const { UnavailableJudge } = await load();
    const j = new UnavailableJudge();
    const a = await j.judge({ language: "python", source: "a" });
    const snapshot = { ...a };
    try {
      (a as Record<string, unknown>).status = "ok";
      (a as Record<string, unknown>).reason = "hacked";
    } catch {
      // frozen results are fine
    }
    const b = await j.judge({ language: "python", source: "b" });
    expect(b).toEqual(snapshot);
    expect(b.status).toBe("unavailable");
  });
});

describe("default judge", () => {
  test("getJudge returns the same UnavailableJudge instance as defaultJudge", async () => {
    const { getJudge, defaultJudge, UnavailableJudge } = await load();
    expect(getJudge()).toBe(getJudge());
    expect(getJudge()).toBe(defaultJudge);
    expect(defaultJudge).toBeInstanceOf(UnavailableJudge);
    const r = await getJudge().judge({ language: "python", source: "print(1)" });
    expect(r.status).toBe("unavailable");
  });

  test("no setter, reset or registry is exported", async () => {
    const mod = await load();
    const keys = Object.keys(mod);
    for (const banned of ["setJudge", "resetJudge", "registerJudge", "registry", "judgeRegistry"]) {
      expect(keys, `should not export ${banned}`).not.toContain(banned);
    }
  });

  test("unit tests live in tests/code/code_judge.test.ts", () => {
    expect(existsSync(path("tests/code/code_judge.test.ts"))).toBe(true);
  });
});

describe("nothing under src/ executes code", () => {
  function walk(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(name)) out.push(full);
    }
    return out;
  }

  test("src/ has no eval, Function, child_process, vm, worker_threads or Deno.Command", () => {
    const banned = [/\beval\s*\(/, /new\s+Function\b/, /child_process/, /node:vm/, /\bvm\.runIn/, /worker_threads/, /Deno\.Command/];
    const files = walk(path("src"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const re of banned) expect(re.test(text), `${f} matches ${re}`).toBe(false);
    }
  });

  test("code-judge.ts makes no network calls", async () => {
    await load();
    const text = readFileSync(FILE, "utf8");
    expect(/\bfetch\s*\(/.test(text)).toBe(false);
    expect(/XMLHttpRequest|WebSocket|node:http|node:net/.test(text)).toBe(false);
  });
});
