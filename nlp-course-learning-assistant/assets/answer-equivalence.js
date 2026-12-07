const OFFLINE_ANSWER_LENGTH_LIMIT = 128;
const OFFLINE_NUMBER_DIGIT_LIMIT = 32;
const OFFLINE_RATIONAL_LIMIT = 10n ** 72n;
const OFFLINE_PAREN_LIMIT = 12;

const OFFLINE_VULGAR_FRACTIONS = {
  "¼": "(1/4)", "½": "(1/2)", "¾": "(3/4)", "⅐": "(1/7)",
  "⅑": "(1/9)", "⅒": "(1/10)", "⅓": "(1/3)", "⅔": "(2/3)",
  "⅕": "(1/5)", "⅖": "(2/5)", "⅗": "(3/5)", "⅘": "(4/5)",
  "⅙": "(1/6)", "⅚": "(5/6)", "⅛": "(1/8)", "⅜": "(3/8)",
  "⅝": "(5/8)", "⅞": "(7/8)", "↉": "(0/3)"
};

function normalizeOfflineMath(answer) {
  // Fullwidth ASCII is safe here. General NFKC can turn a superscript into a digit.
  return answer.replace(/[\uFF01-\uFF5E]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xFEE0))
    .replace(/−/g, "-").replace(/[÷⁄∕]/g, "/").replace(/×/g, "*").trim();
}

function reduceOfflineRational(numerator, denominator) {
  if (denominator === 0n) throw new SyntaxError("Zero denominator");
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  let a = numerator < 0n ? -numerator : numerator;
  let b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  numerator /= a;
  denominator /= a;
  if (numerator > OFFLINE_RATIONAL_LIMIT || numerator < -OFFLINE_RATIONAL_LIMIT || denominator > OFFLINE_RATIONAL_LIMIT) {
    throw new RangeError("Rational exceeds offline answer limits");
  }
  return [numerator, denominator];
}

function parseOfflineRational(answer) {
  const input = answer.replace(/[¼½¾⅐-⅞↉]/g, char => OFFLINE_VULGAR_FRACTIONS[char]);
  const decimal = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d{1,2}))?/y;
  let position = 0;

  function skipSpace() {
    while (position < input.length && /\s/.test(input[position])) position++;
  }

  function take(character) {
    skipSpace();
    if (input[position] !== character) return false;
    position++;
    return true;
  }

  function readLiteral() {
    decimal.lastIndex = position;
    const match = decimal.exec(input);
    if (!match) throw new SyntaxError("Expected a number");
    position = decimal.lastIndex;
    const [integer, fractional = ""] = match[0].split(/[eE]/, 1)[0].split(".");
    const digits = integer + fractional;
    const exponent = Number(match[1] ?? "0");
    if (digits.length > OFFLINE_NUMBER_DIGIT_LIMIT || Math.abs(exponent) > OFFLINE_NUMBER_DIGIT_LIMIT) {
      throw new RangeError("Decimal exceeds offline answer limits");
    }
    const power = exponent - fractional.length;
    return power < 0
      ? reduceOfflineRational(BigInt(digits), 10n ** BigInt(-power))
      : reduceOfflineRational(BigInt(digits) * 10n ** BigInt(power), 1n);
  }

  function readFactor(depth) {
    skipSpace();
    const atStart = position === 0;
    const negative = take("-");
    if (!negative) take("+");
    let value;
    if (take("(")) {
      if (depth === OFFLINE_PAREN_LIMIT) throw new RangeError("Too many nested parentheses");
      value = readSum(depth + 1);
      if (!take(")")) throw new SyntaxError("Unclosed parentheses");
    } else {
      value = readLiteral();
    }
    if (take("%")) {
      skipSpace();
      if (!atStart || position !== input.length) throw new SyntaxError("Use a single value with a percent sign");
      value = reduceOfflineRational(value[0], value[1] * 100n);
    }
    return [negative ? -value[0] : value[0], value[1]];
  }

  function readProduct(depth) {
    let left = readFactor(depth);
    while (true) {
      const multiply = take("*");
      if (!multiply && !take("/")) return left;
      const [numerator, denominator] = readFactor(depth);
      left = multiply
        ? reduceOfflineRational(left[0] * numerator, left[1] * denominator)
        : reduceOfflineRational(left[0] * denominator, left[1] * numerator);
    }
  }

  function readSum(depth) {
    let left = readProduct(depth);
    while (true) {
      const plus = take("+");
      if (!plus && !take("-")) return left;
      const [numerator, denominator] = readProduct(depth);
      const scaledNumerator = left[0] * denominator + (plus ? numerator : -numerator) * left[1];
      left = reduceOfflineRational(scaledNumerator, left[1] * denominator);
    }
  }

  const [numerator, denominator] = readSum(0);
  skipSpace();
  if (position !== input.length) throw new SyntaxError("Unexpected input following the number");
  return denominator === 1n ? numerator.toString() : `${numerator}/${denominator}`;
}

function parseOfflineChineseInteger(answer) {
  const digits = "零一二三四五六七八九";
  const negative = /^[-负負]/.test(answer);
  const input = answer.replace(/^[-+负負]/, "").replace(/〇/g, "零").replace(/[两兩](?=[百千]|$)/g, "二");
  if (input === "零") return "0";
  const slots = /^(?:([一二三四五六七八九])千)?(?:零?([一二三四五六七八九])百)?(?:零?([一二三四五六七八九]?)十)?(?:零?([一二三四五六七八九]))?$/.exec(input);
  if (!slots || !input) return null;

  // Require standard place wording. For example, 一百五 omits a place and is ambiguous.
  const places = [1000, 100, 10, 1];
  const units = ["千", "百", "十", ""];
  let spelling = "";
  let previousPlace = -1;
  let value = 0;
  for (let index = 0; index < places.length; index++) {
    const slot = slots[index + 1];
    if (slot === undefined) continue;
    const digit = slot ? digits.indexOf(slot) : 1;
    if (previousPlace >= 0 && index > previousPlace + 1) spelling += "零";
    if (spelling || places[index] !== 10 || digit !== 1) spelling += digits[digit];
    spelling += units[index];
    value += digit * places[index];
    previousPlace = index;
  }
  if (input !== spelling && !(spelling.startsWith("十") && input === "一" + spelling)) return null;
  return String(negative ? -value : value);
}

function parseOfflineIntegerSequence(answer) {
  let input = answer.replace(/【/g, "[").replace(/】/g, "]");
  const closer = input[0] === "[" ? "]" : input[0] === "(" ? ")" : null;
  if (closer) {
    if (!input.endsWith(closer)) return null;
    input = input.slice(1, -1).trim();
    if (!input) return "[]";
  }

  const hasComma = /[,、]/.test(input);
  const hasDimensions = /[*xX]/.test(input);
  if (hasComma && hasDimensions) return null;
  const separator = hasComma ? /[,、]/ : hasDimensions ? /[*xX]/ : /\s+/;
  const values = input.split(separator).map(value => value.trim());
  if (hasComma && closer && values[values.length - 1] === "") values.pop();
  if (values.length === 1 && !closer) return null;
  if (!values.every(value => /^[+-]?\d{1,32}$/.test(value))) return null;
  return "[" + values.map(value => BigInt(value).toString()).join(",") + "]";
}

function canonicalOfflineAnswer(answer, kind) {
  if (typeof answer !== "string" || answer.length > OFFLINE_ANSWER_LENGTH_LIMIT) return null;
  const input = normalizeOfflineMath(answer);
  if (!input) return null;
  if (kind === "integer-sequence") return parseOfflineIntegerSequence(input);
  if (kind !== "number") return null;
  const chineseInteger = parseOfflineChineseInteger(input);
  if (chineseInteger !== null) return chineseInteger;
  try {
    return parseOfflineRational(input);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return null;
    throw error;
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { canonicalOfflineAnswer };
}
