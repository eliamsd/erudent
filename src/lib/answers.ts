/**
 * Same rules as the database's normalize_answer(); both must return identical results.
 * Accepted forms (optional leading + or -, unicode minus − and fraction slash ⁄ allowed):
 *   integers           "007" → "7", "1,000" → "1000"
 *   exact decimals     "0.75" → "3/4", ".5" → "1/2", "1,000.5" → "2001/2" ("1." is invalid)
 *   fractions          "6/8" → "3/4", " -3 / -4 " → "3/4", "5/-10" → "-1/2"
 *   mixed numbers      "1 1/2" → "3/2", "-1 1/2" → "-3/2"
 * Anything else ("1e3", "1,00", "1 000", "3/0", over 40 characters) → null.
 * Used by the question importer to catch bad answers before they reach the database.
 */

// Explicit whitespace set so TS and SQL agree (String.prototype.trim also strips unicode spaces).
const WS = "[ \\t\\n\\r\\f\\v]";
const TRIM = new RegExp(`^${WS}+|${WS}+$`, "g");
const AROUND_SLASH = new RegExp(`${WS}*/${WS}*`, "g");

const INTEGER = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)$/;
const DECIMAL = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)?\.(\d+)$/;
const FRACTION = /^([+-]?\d+)\/([+-]?\d+)$/;
const MIXED = /^([+-]?)(\d+) +(\d+)\/(\d+)$/;

type Ratio = [bigint, bigint];

const signed = (sign: string, x: bigint) => (sign === "-" ? -x : x);

function parseInteger(s: string): Ratio | null {
  const m = s.match(INTEGER);
  return m ? [signed(m[1], BigInt(m[2].replace(/,/g, ""))), 1n] : null;
}

function parseDecimal(s: string): Ratio | null {
  const m = s.match(DECIMAL);
  if (!m) return null;
  const whole = (m[2] ?? "").replace(/,/g, "");
  return [signed(m[1], BigInt(whole + m[3])), 10n ** BigInt(m[3].length)];
}

function parseFraction(s: string): Ratio | null {
  const m = s.match(FRACTION);
  return m ? [BigInt(m[1]), BigInt(m[2])] : null;
}

function parseMixed(s: string): Ratio | null {
  const m = s.match(MIXED);
  if (!m) return null;
  const den = BigInt(m[4]);
  return [signed(m[1], BigInt(m[2]) * den + BigInt(m[3])), den];
}

function reduce([num, den]: Ratio): string | null {
  if (den === 0n) return null;
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const abs = (x: bigint) => (x < 0n ? -x : x);
  const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
  const g = gcd(abs(num), den) || 1n;
  num /= g;
  den /= g;
  return den === 1n ? num.toString() : `${num}/${den}`;
}

export function normalizeAnswer(raw: string): string | null {
  let s = raw.replace(/\u2212/g, "-").replace(/\u2044/g, "/").replace(TRIM, "");
  if (s.length > 40) return null;
  s = s.replace(AROUND_SLASH, "/");
  const r = parseInteger(s) ?? parseDecimal(s) ?? parseFraction(s) ?? parseMixed(s);
  return r ? reduce(r) : null;
}
