import { expect, test } from "vitest";
import { normalizeAnswer } from "../src/lib/answers";
import { answerCases } from "./answer-cases";

test("normalizeAnswer matches the shared answer table", () => {
  for (const { input, expected } of answerCases) expect(normalizeAnswer(input), JSON.stringify(input)).toBe(expected);
});
