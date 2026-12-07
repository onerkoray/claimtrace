import { parse } from "csv-parse/sync";
import { FileError, LocalFiles } from "./files.js";
import { DuplicateJsonKey, readJson } from "./json.js";
import { sourceFormat } from "./schema.js";
import type { Selector, Source, ValueType } from "./schema.js";

export type Scalar =
  | { type: "number"; value: number }
  | { type: "string"; value: string }
  | { type: "boolean"; value: boolean }
  | { type: "date"; value: string };

type ReadResult = { scalar: Scalar; reason?: never } | { scalar?: never; reason: string };
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const numberPattern = /^[+-]?(?:\d+(?:\.\d+)?)(?:e[+-]?\d+)?(?![\s\S])/iu;

export function safeNumber(value: number) {
  return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
}

export function scalar(value: unknown, type: ValueType, plainText: boolean): Scalar | undefined {
  switch (type) {
    case "number": {
      const number = plainText && typeof value === "string" && numberPattern.test(value) ? Number(value) : value;
      return typeof number === "number" && safeNumber(number) ? { type, value: number } : undefined;
    }
    case "boolean":
      if (plainText && (value === "true" || value === "false")) return { type, value: value === "true" };
      return typeof value === "boolean" ? { type, value } : undefined;
    case "string":
      return typeof value === "string" ? { type, value } : undefined;
    case "date":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?![\s\S])/u.test(value)) return undefined;
      const date = Date.parse(`${value}T00:00:00.000Z`);
      return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value ? { type, value } : undefined;
  }
}

function pointer(root: unknown, path: string): unknown {
  let value = root;
  if (path === "") return value;
  for (const raw of path.slice(1).split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(value) && !/^(?:0|[1-9]\d*)(?![\s\S])/u.test(key)) return undefined;
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

type Selection = { value: unknown } | { reason: string };
type Adapter = (text: string) => (selector: Selector) => Selection;

const jsonAdapter: Adapter = text => {
  const parsed = readJson(text);
  return selector => {
    if (selector.kind === "pointer") return { value: pointer(parsed, selector.pointer) };
    if (selector.kind !== "length") return { reason: "invalid_selector" };
    const value = pointer(parsed, selector.pointer);
    if (value === undefined) return { value };
    if (Array.isArray(value)) return { value: value.length };
    if (value !== null && typeof value === "object") return { value: Object.keys(value).length };
    return { reason: "json_not_a_collection" };
  };
};

/** sum, min, max, mean and count_distinct read every non-empty cell. */
function aggregate(op: string, cells: string[]): Selection {
  if (op === "count_distinct") return { value: new Set(cells).size };
  const numbers: number[] = [];
  for (const cell of cells) {
    if (!numberPattern.test(cell)) return { reason: "csv_value_not_number" };
    numbers.push(Number(cell));
  }
  if (op === "sum") return { value: numbers.reduce((total, value) => total + value, 0) };
  if (!numbers.length) return { reason: "csv_no_matching_rows" };
  if (op === "min") return { value: Math.min(...numbers) };
  if (op === "max") return { value: Math.max(...numbers) };
  return { value: numbers.reduce((total, value) => total + value, 0) / numbers.length };
}

const readCsv: Adapter = text => {
  const rows = parse(text, { bom: true, skip_empty_lines: true, max_record_size: 65536 }) as string[][];
  const [header, ...records] = rows;
  if (!header || !header.length) return () => ({ reason: "csv_header_missing" });
  if (new Set(header).size !== header.length) return () => ({ reason: "csv_header_ambiguous" });
  return selector => {
    if (selector.kind === "aggregate") {
      const conditions = (selector.where ?? []).map(item => ({ index: header.indexOf(item.column), equals: item.equals }));
      const column = selector.column === undefined ? -1 : header.indexOf(selector.column);
      if (conditions.some(item => item.index < 0) || (selector.column !== undefined && column < 0)) {
        return { reason: "csv_column_missing" };
      }
      const rows = records.filter(row => conditions.every(item => row[item.index] === item.equals));
      if (selector.op === "count") return { value: rows.length };
      return aggregate(selector.op, rows.map(row => row[column] ?? "").filter(cell => cell !== ""));
    }
    if (selector.kind !== "row") return { reason: "invalid_selector" };
    const key = header.indexOf(selector.key);
    const column = header.indexOf(selector.column);
    if (key < 0 || column < 0) return { reason: "csv_column_missing" };
    let value: string | undefined;
    for (const row of records) {
      if (row[key] !== selector.equals) continue;
      if (value !== undefined) return { reason: "csv_row_ambiguous" };
      value = row[column];
    }
    return { value };
  };
};

const adapters = { json: jsonAdapter, csv: readCsv } satisfies Record<string, Adapter>;

export class Sources {
  private cached: { identity: string; format: keyof typeof adapters; select: ReturnType<Adapter> } | undefined;

  constructor(private readonly files: LocalFiles) {}

  async read(source: Source, selector: Selector, type: ValueType, canonical: string): Promise<ReadResult> {
    const format = sourceFormat(source);
    try {
      if (this.cached?.identity !== canonical || this.cached.format !== format) {
        const text = await this.files.read(source.path, MAX_SOURCE_BYTES, canonical);
        this.cached = { identity: canonical, format, select: adapters[format](text) };
      }
      const selected = this.cached.select(selector);
      if ("reason" in selected) return selected;
      if (selected.value === undefined || selected.value === null) return { reason: "source_value_missing" };
      const computed = selector.kind === "length" || selector.kind === "aggregate";
      const normalized = scalar(selected.value, type, format === "csv" && !computed);
      return normalized ? { scalar: normalized } : { reason: "source_type_mismatch" };
    } catch (error) {
      if (error instanceof DuplicateJsonKey) return { reason: "json_key_ambiguous" };
      return { reason: error instanceof FileError ? error.code : "source_parse_error" };
    }
  }
}
