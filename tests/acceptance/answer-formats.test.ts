import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { normalizeAnswer } from "../../src/lib/answers";
import { createDb, type Db } from "../db/harness";

// Definition of done: decimals, thousands commas, mixed numbers, leading +, unicode slash, same in TS and SQL.

const ROOT = join(__dirname, "../..");
const MIGRATION = join(ROOT, "supabase/migrations/20261230150000_answer_formats.sql");
const CASES_FILE = join(ROOT, "tests/answer-cases.ts");

const EXPECTED: [string, string | null][] = [
  // exact decimals, never rounded
  ["0.75", "3/4"],
  [".5", "1/2"],
  ["2.0", "2"],
  ["-1.25", "-5/4"],
  ["0.33", "33/100"],
  ["0.5", "1/2"],
  ["-.5", "-1/2"],
  ["-0.0", "0"],
  ["1.", null],
  // thousands commas, correct groups only
  ["1,000", "1000"],
  ["12,345,678", "12345678"],
  ["1,00", null],
  ["10,00", null],
  ["1,000.5", "2001/2"],
  // mixed numbers
  ["1 1/2", "3/2"],
  ["-1 1/2", "-3/2"],
  ["1 1/2/3", null],
  ["1 000", null],
  // leading +, spaces around the slash, unicode minus and fraction slash
  ["+9", "9"],
  ["+0.75", "3/4"],
  ["3 / 4", "3/4"],
  [" -3 / -4 ", "3/4"],
  ["\u221212", "-12"],
  ["\u22121.25", "-5/4"],
  ["1\u20442", "1/2"],
  // old cases
  ["6/8", "3/4"],
  ["007", "7"],
  ["4/2", "2"],
  ["3/0", null],
  ["-0", "0"],
  ["5/-10", "-1/2"],
  ["abc", null],
  ["1/1", "1"],
  ["0/5", "0"],
  ["12/18", "2/3"],
  ["1e3", null],
  ["", null],
  // 40-character limit
  ["1".repeat(40), "1".repeat(40)],
  ["1".repeat(41), null],
];

// No fixed expectation here: TS and SQL just have to agree.
const PARITY = [
  "1  1/2", "1 1/-2", "1,000/3", "1.5/2", "- 3", "+-3", "--3", "1 1/0", "0 1/2", "1 3/2",
  "  7  ", "1,234,567.890", "00.50", "1/2/3", "1 /2", "1/ 2", "1\t1/2", "1, 000", ",5", "1,",
  "+", "-", ".", "/", "1 -1/2", "-1 -1/2", "+1 1/2", "\u22121 1/2", "1 2", "1..5", "1.5.2", "0x10",
  " ".repeat(5) + "1".repeat(40), "1,000,00", "1234,567", "+.5", "5/+10", "2 0/5",
];

let db: Db;
beforeAll(async () => {
  db = await createDb();
}, 180_000);

const sql = async (input: string) => (await db.query<{ v: string | null }>(`select public.normalize_answer($1) v`, [input])).rows[0].v;

describe("normalizeAnswer (TS)", () => {
  test("matches the expected table", () => {
    for (const [input, expected] of EXPECTED) expect(normalizeAnswer(input), JSON.stringify(input)).toBe(expected);
  });
});

describe("normalize_answer (SQL)", () => {
  test("matches the expected table", async () => {
    for (const [input, expected] of EXPECTED) expect(await sql(input), JSON.stringify(input)).toBe(expected);
  });

  test("agrees with TS on extra inputs", async () => {
    for (const input of PARITY) expect(normalizeAnswer(input), JSON.stringify(input)).toBe(await sql(input));
  });

  test("null in, null out", async () => {
    expect((await db.query<{ v: string | null }>(`select public.normalize_answer(null) v`)).rows[0].v).toBeNull();
  });

  test("one function, plpgsql immutable, search_path pinned, grants kept", async () => {
    const fns = await db.query<{ proconfig: string[] | null; provolatile: string; lang: string }>(
      `select p.proconfig, p.provolatile, l.lanname lang from pg_proc p join pg_language l on l.oid = p.prolang
        where p.proname = 'normalize_answer'`,
    );
    expect(fns.rows).toHaveLength(1);
    expect(fns.rows[0].lang).toBe("plpgsql");
    expect(fns.rows[0].provolatile).toBe("i");
    expect(fns.rows[0].proconfig ?? []).toContain("search_path=public, private, pg_temp");
    const priv = await db.query<{ anon: boolean; auth: boolean; svc: boolean }>(
      `select has_function_privilege('anon', 'public.normalize_answer(text)', 'execute') anon,
              has_function_privilege('authenticated', 'public.normalize_answer(text)', 'execute') auth,
              has_function_privilege('service_role', 'public.normalize_answer(text)', 'execute') svc`,
    );
    expect(priv.rows[0]).toEqual({ anon: true, auth: true, svc: true });
  });

  test("questions trigger stores the normalized form of a decimal answer", async () => {
    const r = await db.query<{ answer: string }>(
      `insert into questions (tier, topic, prompt, answer) values (1, 'Algebra', 'acceptance decimal', '0.75') returning answer`,
    );
    expect(r.rows[0].answer).toBe("3/4");
  });
});

describe("migration and shared case table", () => {
  test("the migration only replaces normalize_answer, with the search_path inside", () => {
    expect(existsSync(MIGRATION), "supabase/migrations/20261230150000_answer_formats.sql should exist").toBe(true);
    const src = readFileSync(MIGRATION, "utf8").toLowerCase();
    expect(src).toMatch(/create\s+or\s+replace\s+function\s+public\.normalize_answer\s*\(/);
    expect(src.match(/create\s+(or\s+replace\s+)?function/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/set\s+search_path\s*=\s*public\s*,\s*private\s*,\s*pg_temp/);
    expect(src).not.toMatch(/create\s+(table|schema)/);
  });

  test("tests/answer-cases.ts holds the {input, expected} table with every required case", async () => {
    expect(existsSync(CASES_FILE), "tests/answer-cases.ts should exist").toBe(true);
    const mod = (await import("../answer-cases")) as Record<string, unknown>;
    const cases = mod.answerCases as { input: string; expected: string | null }[];
    expect(Array.isArray(cases), "answerCases export").toBe(true);
    for (const c of cases) {
      expect(typeof c.input).toBe("string");
      expect(c.expected === null || typeof c.expected === "string").toBe(true);
    }
    const required = [
      "0.75", ".5", "2.0", "-1.25", "0.33", "1,000", "12,345,678", "1,00", "10,00", "1 1/2", "-1 1/2",
      "1e3", "1 1/2/3", "1.", "-.5", "1,000.5", "0/5", "3/0", "6/8", " -3 / -4 ", "007", "4/2", "-0", "5/-10", "abc", "12/18",
    ];
    const byInput = new Map(cases.map((c) => [c.input, c.expected]));
    for (const input of required) {
      expect(byInput.has(input), `answer-cases has ${JSON.stringify(input)}`).toBe(true);
      expect(byInput.get(input), JSON.stringify(input)).toBe(EXPECTED.find(([i]) => i === input)?.[1]);
    }
    expect(cases.some((c) => c.input.length > 40 && c.expected === null), "an over-length case").toBe(true);
    expect(cases.some((c) => c.input.includes("\u2212")), "a unicode minus case").toBe(true);
    expect(cases.some((c) => c.input.includes("\u2044")), "a fraction slash case").toBe(true);
    expect(cases.some((c) => c.input.startsWith("+")), "a leading + case").toBe(true);
  });

  test("both the TS and the DB test run the shared table", () => {
    const ts = join(ROOT, "tests/answers.test.ts");
    expect(existsSync(ts), "tests/answers.test.ts should exist").toBe(true);
    expect(readFileSync(ts, "utf8")).toMatch(/from\s+["']\.\/answer-cases["']/);
    expect(readFileSync(join(ROOT, "tests/db/answers.test.ts"), "utf8")).toMatch(/from\s+["']\.\.\/answer-cases["']/);
  });
});
