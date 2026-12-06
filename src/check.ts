import { Sources } from "./adapters.js";
import { currentText, evaluate, summarize } from "./evaluator.js";
import { FileError, LocalFiles } from "./files.js";
import { ImpactGraph } from "./graph.js";
import { DuplicateJsonKey, readJson } from "./json.js";
import { parseMarkdown } from "./parser.js";
import { manifestSchema, reportSchema, resolveSettings, sourceFormat } from "./schema.js";
import type { Claim, Report, Result, Source } from "./schema.js";

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

export async function check(files: LocalFiles, manifestPath: string): Promise<Report> {
  let manifestInput: unknown;
  try {
    manifestInput = readJson(await files.read(manifestPath, MAX_MANIFEST_BYTES));
  } catch (error) {
    if (error instanceof FileError) throw error;
    if (error instanceof DuplicateJsonKey) throw new FileError("ambiguous_manifest_json");
    throw new FileError("invalid_manifest_json");
  }
  const validated = manifestSchema.safeParse(manifestInput);
  if (!validated.success) {
    const locations = validated.error.issues.slice(0, 8).map(issue => {
      const field = issue.path.map(String).join(".").replace(/[^\w.-]/gu, "?").slice(0, 120) || "(root)";
      const message = issue.message.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 140);
      return `${field} (${message})`;
    });
    throw new FileError(`invalid_manifest at ${locations.join(", ")}`);
  }
  const manifest = validated.data;
  const byDocument = new Map<string, Claim[]>();
  for (const source of Object.values(manifest.sources)) files.protect(source.path);
  for (const claim of manifest.claims) {
    files.protect(claim.document);
    const group = byDocument.get(claim.document) ?? [];
    group.push(claim);
    byDocument.set(claim.document, group);
  }

  const graph = new ImpactGraph();
  const sources = new Sources(files);
  const results: Result[] = [];
  const diagnostics: Report["diagnostics"] = [];
  const identities = new Map<string, { canonical: string } | { reason: string }>();
  const summary: Report["summary"] = { ok: 0, stale: 0, format_mismatch: 0, missing_source: 0, warnings: 0 };

  async function sourceIdentity(source: Source) {
    const existing = identities.get(source.path);
    if (existing) return existing;
    let identity: { canonical: string } | { reason: string };
    try {
      identity = { canonical: await files.inputIdentity(source.path) };
    } catch (error) {
      identity = { reason: error instanceof FileError ? error.code : "file_unreadable" };
    }
    identities.set(source.path, identity);
    return identity;
  }

  // Resolve even unused sources so an output cannot overwrite a declared source through an alias.
  for (const source of Object.values(manifest.sources)) await sourceIdentity(source);

  for (const [document, claims] of byDocument) {
    let parsed: ReturnType<typeof parseMarkdown> | undefined;
    let documentError: string | undefined;
    try {
      parsed = parseMarkdown(await files.read(document, MAX_DOCUMENT_BYTES));
    } catch (error) {
      documentError = error instanceof FileError ? error.code : "markdown_parse_error";
    }

    if (parsed) {
      const ids = new Set(claims.map(claim => claim.id));
      for (const item of parsed.diagnostics) {
        diagnostics.push({ location: { file: document, line: item.line }, code: item.code, id: item.id });
      }
      for (const [id, markers] of parsed.markers) {
        if (!ids.has(id)) {
          for (const marker of markers) {
            diagnostics.push({ location: { file: document, line: marker.line }, code: "unknown_marker", id });
          }
        }
      }
    }

    for (const claim of claims) {
      const source = manifest.sources[claim.source];
      if (!source) throw new FileError("unknown_source");
      const identity = await sourceIdentity(source);
      const settings = resolveSettings(manifest, source, claim);
      const markers = parsed?.markers.get(claim.id) ?? [];
      const [marker] = markers;
      const location = { file: document, line: marker?.line ?? null };
      const impact = graph.add("canonical" in identity ? identity.canonical : source.path,
        sourceFormat(source), claim.selector, claim.id, location);
      const fields = {
        id: claim.id, location, impact, source: source.path,
        field: claim.selector.kind === "pointer" ? claim.selector.pointer : claim.selector.column,
      };
      const selected = "canonical" in identity ? await sources.read(source, claim, identity.canonical)
        : { scalar: undefined, reason: identity.reason };
      const current = selected.scalar ? summarize(currentText(selected.scalar, settings)) : null;
      const published = markers.length === 1 && marker?.text != null ? summarize(marker.text) : null;
      let result: Result;
      if (documentError || markers.length !== 1 || marker?.text == null) {
        const reason = documentError ? `document_${documentError}`
          : markers.length > 1 ? "marker_ambiguous" : marker ? "marker_invalid" : "marker_missing";
        result = { ...fields, status: "format_mismatch", reason, published, current };
        if (selected.reason) diagnostics.push({ id: claim.id, location, code: `missing_source:${selected.reason}` });
      } else if (!selected.scalar) {
        result = { ...fields, status: "missing_source", reason: selected.reason, published, current };
      } else {
        result = { ...fields, ...evaluate(marker.text, selected.scalar, settings), published, current };
      }
      summary[result.status] += 1;
      results.push(result);
    }
  }
  summary.warnings = diagnostics.length;
  return reportSchema.parse({ version: 1, summary, results, diagnostics, impact: graph.all() });
}
