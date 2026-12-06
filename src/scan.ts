import { parse } from "csv-parse/sync";
import { fromMarkdown } from "mdast-util-from-markdown";
import { display } from "./evaluator.js";
import { FileError, LocalFiles } from "./files.js";
import { readJson } from "./json.js";
import { parseMarkdown } from "./parser.js";
import { manifestSchema, resolveSettings, sourceFormat } from "./schema.js";
import type { Manifest, Selector, Settings } from "./schema.js";

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_CANDIDATES = 500;
const numeric = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu;

type Field = { source: string; selector: Selector; value: number };
type Node = { type: string; value?: string; position?: { start: { line: number; offset?: number } }; children?: Node[] };

export interface Candidate {
  file: string;
  line: number;
  text: string;
  /** Claims that would bind this number; more than one means ambiguous. */
  claims: Array<{
    id: string; document: string; source: string; selector: Selector; type: "number";
    rule: { kind: "formatted_number"; fractionDigits: number };
    thousands?: "";
  }>;
}

function* jsonLeaves(value: unknown, pointer = ""): Generator<[string, number]> {
  if (typeof value === "number" && Number.isFinite(value)) yield [pointer, value];
  else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* jsonLeaves(item, `${pointer}/${index}`);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      yield* jsonLeaves(item, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    }
  }
}

function csvFields(text: string): Array<[Selector, number]> {
  const [header, ...rows] = parse(text, { bom: true, skip_empty_lines: true, max_record_size: 65536 }) as string[][];
  if (!header) return [];
  const keyIndex = header.findIndex((_, column) => {
    const keys = rows.map(row => row[column] ?? "");
    return keys.every(Boolean) && new Set(keys).size === keys.length;
  });
  const key = header[keyIndex];
  if (key === undefined) return [];
  const out: Array<[Selector, number]> = [];
  for (const row of rows) {
    for (const [index, column] of header.entries()) {
      const cell = row[index] ?? "";
      if (index !== keyIndex && numeric.test(cell)) {
        out.push([{ kind: "row", key, equals: row[keyIndex] ?? "", column }, Number(cell)]);
      }
    }
  }
  return out;
}

/** How a document could write this number: grouped or not, 0–2 decimals. */
function renderings(value: number, settings: Settings): Array<[string, number, boolean]> {
  const forms = new Map<string, [number, boolean]>();
  const digitsList = Number.isInteger(value) ? [0] : [0, 1, 2];
  for (const digits of digitsList) {
    for (const thousands of new Set([settings.thousands, ""])) {
      const text = display(value, { ...settings, thousands }, digits);
      if (text.replace(/\D/gu, "").length >= 3 && !forms.has(text)) forms.set(text, [digits, thousands !== ""]);
    }
  }
  return [...forms].map(([text, [digits, grouped]]) => [text, digits, grouped]);
}

function slug(text: string) {
  return text.toLowerCase().replace(/\.md$/u, "").replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 40) || "doc";
}

export async function scan(files: LocalFiles, manifestPath: string): Promise<{ version: 1; candidates: Candidate[]; truncated: boolean }> {
  let manifest: Manifest;
  try {
    manifest = manifestSchema.parse(readJson(await files.read(manifestPath, MAX_MANIFEST_BYTES)));
  } catch (error) {
    throw error instanceof FileError ? error : new FileError("invalid_manifest");
  }
  const index = new Map<string, Array<Field & { digits: number; ungrouped: boolean }>>();
  for (const [name, source] of Object.entries(manifest.sources)) {
    const settings = resolveSettings(manifest, source, {});
    let fields: Array<[Selector, number]>;
    try {
      const text = await files.read(source.path, MAX_SOURCE_BYTES);
      fields = sourceFormat(source) === "json"
        ? [...jsonLeaves(readJson(text))].map(([pointer, value]) => [{ kind: "pointer", pointer }, value])
        : csvFields(text);
    } catch {
      continue;
    }
    for (const [selector, value] of fields) {
      for (const [text, digits, grouped] of renderings(value, settings)) {
        const ungrouped = !grouped && settings.thousands !== "" && Math.abs(value) >= 1000;
        index.set(text, [...(index.get(text) ?? []), { source: name, selector, value, digits, ungrouped }]);
      }
    }
  }
  const candidates: Candidate[] = [];
  const documents = [...new Set(manifest.claims.map(claim => claim.document))];
  const counter = new Map<string, number>();
  for (const document of documents) {
    let markdown: string;
    try {
      markdown = await files.read(document, MAX_DOCUMENT_BYTES);
    } catch {
      continue;
    }
    const claimed = [...parseMarkdown(markdown).markers.values()].flat()
      .flatMap(marker => marker.range ? [marker.range] : []);
    const visit = (node: Node) => {
      if (node.type === "code" || node.type === "inlineCode" || node.type === "html") return;
      const offset = node.position?.start.offset;
      if (node.type === "text" && typeof node.value === "string" && offset !== undefined
        && markdown.slice(offset, offset + node.value.length) === node.value) {
        const tokens: Array<[string, number]> = [];
        for (const match of node.value.matchAll(/[+-]?\d(?:[\d.,  ' ]*\d)?/gu)) {
          // "Phase 0 2026" is two numbers; "40 100 473" may be one.
          if (index.has(match[0]) || !match[0].includes(" ")) tokens.push([match[0], match.index ?? 0]);
          else {
            let at = match.index ?? 0;
            for (const piece of match[0].split(" ")) {
              tokens.push([piece, at]);
              at += piece.length + 1;
            }
          }
        }
        for (const [token, position] of tokens) {
          const start = offset + position;
          if (claimed.some(([from, to]) => start >= from && start < to)) continue;
          const hits = index.get(token);
          if (!hits) continue;
          const line = markdown.slice(0, start).split("\n").length;
          const base = slug(document);
          candidates.push({
            file: document, line, text: token,
            claims: hits.map(hit => {
              const n = (counter.get(base) ?? 0) + 1;
              counter.set(base, n);
              return {
                id: `${base}.n${n}`, document, source: hit.source, selector: hit.selector, type: "number" as const,
                rule: { kind: "formatted_number" as const, fractionDigits: hit.digits },
                ...(hit.ungrouped ? { thousands: "" as const } : {}),
              };
            }),
          });
        }
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(fromMarkdown(markdown) as Node);
  }
  return { version: 1, candidates: candidates.slice(0, MAX_CANDIDATES), truncated: candidates.length > MAX_CANDIDATES };
}
