import { safeNumber, scalar } from "./adapters.js";
import type { Scalar } from "./adapters.js";
import type { Settings, Status } from "./schema.js";

function localNumber(text: string, { decimal, thousands, locale }: Settings) {
  const groups = text.split(decimal);
  if (groups.length > 2) return undefined;
  const [whole = "", fraction] = groups;
  const sign = /^[+-]/u.test(whole) ? whole[0] : "";
  const unsigned = sign ? whole.slice(1) : whole;
  const blocks = thousands ? unsigned.split(thousands) : [unsigned];
  if (blocks.some(block => !/^\d+(?![\s\S])/u.test(block))
    || (fraction !== undefined && !/^\d+(?![\s\S])/u.test(fraction))) return undefined;
  if (blocks.length > 1) {
    // Validate grouping against the locale, including non-uniform groups such as en-IN.
    if (blocks.join("").length > 16) return undefined;
    const groups = new Intl.NumberFormat(locale, { numberingSystem: "latn", useGrouping: "always" })
      .formatToParts(BigInt(blocks.join(""))).filter(part => part.type === "integer");
    if (groups.map(part => part.value).join(thousands) !== unsigned) return undefined;
  }
  const value = Number(`${sign}${blocks.join("")}${fraction === undefined ? "" : `.${fraction}`}`);
  return safeNumber(value) ? value : undefined;
}

function display(value: number, settings: Settings, fractionDigits: number) {
  const number = Object.is(value, -0) ? 0 : value;
  const formatter = new Intl.NumberFormat(settings.locale, {
    numberingSystem: "latn",
    useGrouping: settings.thousands ? "always" : false,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
  return formatter.formatToParts(Math.abs(number)).map(part => {
    if (part.type === "group") return settings.thousands;
    if (part.type === "decimal") return settings.decimal;
    return part.value;
  }).reduce((output, part) => output + part, number < 0 ? "-" : "");
}

// Compare the shortest decimal forms of the normalized JS numbers exactly.
function withinTolerance(published: number, current: number, limit: number) {
  const parts = [published, current, limit].map(value => {
    const [coefficient = "", exponent = "0"] = value.toString().split("e");
    const [whole = "", fraction = ""] = coefficient.split(".");
    return { digits: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
  });
  const scale = Math.min(...parts.map(part => part.exponent));
  const [oldUnits = 0n, newUnits = 0n, limitUnits = 0n] = parts
    .map(part => part.digits * 10n ** BigInt(part.exponent - scale));
  const difference = oldUnits - newUnits;
  return difference <= limitUnits && difference >= -limitUnits;
}

export function summarize(text: string) {
  if (text.length <= 120) return { text, truncated: false };
  const preview = text.slice(0, 119).replace(/[\uD800-\uDBFF]$/u, "");
  return { text: `${preview}…`, truncated: true };
}

export function currentText(current: Scalar, settings: Settings) {
  return current.type === "number" && settings.rule.kind === "formatted_number"
    ? display(current.value, settings, settings.rule.fractionDigits)
    : String(current.value);
}

export function evaluate(published: string, current: Scalar, settings: Settings): { status: Status; reason: string } {
  const ok = { status: "ok", reason: "matches" } as const;
  const stale = { status: "stale", reason: "value_changed" } as const;
  const format = { status: "format_mismatch", reason: "published_format_invalid" } as const;
  if (current.type !== "number") {
    const parsed = scalar(published, current.type, true);
    return parsed === undefined ? format : parsed.value === current.value ? ok : stale;
  }

  const parsed = localNumber(published, settings);
  if (parsed === undefined) return format;
  switch (settings.rule.kind) {
    case "exact":
      return parsed === current.value ? ok : stale;
    case "tolerance":
      return withinTolerance(parsed, current.value, settings.rule.absolute) ? ok
        : { status: "stale", reason: "outside_tolerance" };
    case "formatted_number": {
      const digits = settings.rule.fractionDigits;
      const expected = display(current.value, settings, digits);
      if (published === expected) return ok;
      return display(parsed, settings, digits) === expected ? format : stale;
    }
  }
}
