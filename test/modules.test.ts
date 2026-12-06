import assert from "node:assert/strict";
import test from "node:test";
import { scalar } from "../src/adapters.js";
import { evaluate, summarize } from "../src/evaluator.js";
import { DuplicateJsonKey, readJson } from "../src/json.js";
import { parseMarkdown } from "../src/parser.js";
import type { Settings } from "../src/schema.js";

const turkish: Settings = {
  locale: "tr-TR", decimal: ",", thousands: ".",
  rule: { kind: "formatted_number", fractionDigits: 0 },
};

test("finds stale values, incorrect formatting and a current localized total", () => {
  const current = { type: "number", value: 1231 } as const;
  assert.equal(evaluate("1.248", current, turkish).status, "stale");
  assert.equal(evaluate("1231", current, turkish).status, "format_mismatch");
  assert.equal(evaluate("1.231", current, turkish).status, "ok");
  assert.equal(evaluate("1.231", { type: "number", value: 1231.2 }, turkish).status, "ok");
  assert.equal(evaluate("1x231", current, turkish).status, "format_mismatch");
});

test("tolerance honors the decimal boundary and dates are calendar days", () => {
  const settings: Settings = { ...turkish, rule: { kind: "tolerance", absolute: 0.1 } };
  assert.equal(evaluate("0,3", { type: "number", value: 0.2 }, settings).status, "ok");
  assert.equal(evaluate("0,301", { type: "number", value: 0.2 }, settings).status, "stale");
  assert.equal(scalar("2026-02-29", "date", true), undefined);
  assert.deepEqual(scalar("2024-02-29", "date", true), { type: "date", value: "2024-02-29" });
  assert.equal(scalar("false", "boolean", true)?.value, false);
  assert.equal(summarize("x".repeat(200)).text.length, 120);
});

test("uses source line numbers and ignores fenced and inline code", () => {
  const source = [
    "# Title",
    "",
    "```sh",
    "text <!-- claim:ignored -->wrong<!-- /claim -->",
    "```",
    "",
    "Inline `<!-- claim:ignored -->` code.",
    "Text <!-- claim:real -->1.248<!-- /claim --> records.",
    "Text <!-- claim:real -->1.231<!-- /claim --> records.",
  ].join("\r\n");
  const { markers } = parseMarkdown(source);
  assert.equal(markers.has("ignored"), false);
  assert.deepEqual(markers.get("real"), [{ line: 8, text: "1.248" }, { line: 9, text: "1.231" }]);
});

test("rejects ambiguous keys including equivalent escaped spellings", () => {
  assert.throws(() => readJson('{"records": 1, "\\u0072ecords": 2}'), DuplicateJsonKey);
  assert.deepEqual(readJson('{"one":{"records":1},"two":{"records":2}}'), {
    one: { records: 1 }, two: { records: 2 },
  });
});

test("marks rendered markup and escaped text as invalid scalar markers", () => {
  const parsed = parseMarkdown(
    "A <!-- claim:rich -->**label**<!-- /claim -->.\n\nB <!-- claim:escaped -->x&amp;y<!-- /claim -->.",
  );
  assert.deepEqual(parsed.markers.get("rich"), [{ line: 1, text: null }]);
  assert.deepEqual(parsed.markers.get("escaped"), [{ line: 3, text: null }]);
});
