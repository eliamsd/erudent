import { beforeAll, expect, test } from "vitest";
import { normalizeAnswer } from "../../src/lib/answers";
import { answerCases } from "../answer-cases";
import { createDb, type Db } from "./harness";

let db: Db;
beforeAll(async () => {
  db = await createDb();
}, 180_000);

test("importer and database agree with the shared answer table", async () => {
  for (const { input, expected } of answerCases) {
    const r = await db.query<{ v: string | null }>(`select normalize_answer($1) v`, [input]);
    expect(r.rows[0].v, `sql ${JSON.stringify(input)}`).toBe(expected);
    expect(normalizeAnswer(input), `ts ${JSON.stringify(input)}`).toBe(expected);
  }
});
