#!/usr/bin/env node
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { analyse } from "./check.js";
import { applyFixes } from "./fix.js";
import { scan } from "./scan.js";
import { FileError, LocalFiles, writeAtomic } from "./files.js";
import { htmlReport, jsonReport } from "./reporters.js";
import type { Report } from "./schema.js";

const usage = `Usage: claimtrace [options]

  --manifest <path>   Manifest JSON (default: claimtrace.json)
  --root <directory> Workspace root (default: manifest's directory)
  --out-json <path>  JSON report relative to the root (default: report.json)
  --out-html <path>  HTML report relative to the root (default: report.html)
  --fail-on <mode>   drift | missing | any | none (default: any)
  --fix              Rewrite stale and misformatted claim values in their
                     documents, then report on the result
  --scan             List unmarked numbers in the manifest's documents that
                     equal a source value, as candidate claims (JSON)
  --help             Show usage
  --version          Show the installed ClaimTrace version

Exit codes: 0 passed, 1 policy prevented passing, 2 usage or configuration error.
`;
const gates = ["drift", "missing", "any", "none"] as const;
type Gate = typeof gates[number];

function isGate(value: string): value is Gate {
  return gates.some(gate => gate === value);
}

function fails(report: Report, gate: Gate) {
  const summary = report.summary;
  const drift = summary.stale > 0 || summary.format_mismatch > 0
    || report.diagnostics.some(item => !item.code.startsWith("missing_source:"));
  const missing = summary.missing_source > 0
    || report.diagnostics.some(item => item.code.startsWith("missing_source:"));
  return gate === "any" ? drift || missing : gate === "drift" ? drift : gate === "missing" && missing;
}

async function run() {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string" },
      root: { type: "string" },
      "out-json": { type: "string" },
      "out-html": { type: "string" },
      "fail-on": { type: "string" },
      fix: { type: "boolean" },
      scan: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    process.stdout.write(usage);
    return 0;
  }
  if (values.version) {
    const metadata = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
    process.stdout.write(`${metadata.version}\n`);
    return 0;
  }
  const gate = values["fail-on"] ?? "any";
  if (!isGate(gate)) throw new FileError("invalid --fail-on value");
  const manifest = values.manifest ?? "claimtrace.json";
  if (!manifest || values.root === "") throw new FileError("manifest and root paths cannot be empty");
  const root = values.root === undefined ? dirname(resolve(manifest)) : resolve(values.root);
  const manifestPath = values.root === undefined ? basename(manifest)
    : isAbsolute(manifest) ? relative(root, manifest) : manifest;
  if (values.fix && values.scan) throw new FileError("--fix and --scan cannot be combined");
  const files = await LocalFiles.create(root);
  if (values.scan) {
    process.stdout.write(`${JSON.stringify(await scan(files, manifestPath), null, 2)}\n`);
    return 0;
  }
  let { report, fixes } = await analyse(files, manifestPath);
  if (values.fix && fixes.length) {
    const applied = await applyFixes(files, fixes);
    for (const item of applied) process.stdout.write(`ClaimTrace: fixed ${item.claims.join(", ")} in ${item.document}\n`);
    ({ report } = await analyse(await LocalFiles.create(root), manifestPath));
  }
  const json = await files.outputPath(values["out-json"] ?? "report.json");
  const html = await files.outputPath(values["out-html"] ?? "report.html");
  if (json === html || (process.platform === "win32" && json.toLowerCase() === html.toLowerCase())) {
    throw new FileError("JSON and HTML outputs must use different paths");
  }
  await writeAtomic(json, jsonReport(report));
  await writeAtomic(html, htmlReport(report));
  const { ok, stale, format_mismatch, missing_source, warnings } = report.summary;
  process.stdout.write(`ClaimTrace: ${ok} ok, ${stale} stale, ${format_mismatch} format mismatches, ${missing_source} missing sources, ${warnings} warnings\n`);
  return Number(fails(report, gate));
}

try {
  process.exitCode = await run();
} catch (error) {
  const argumentError = error && typeof error === "object" && "code" in error
    && typeof error.code === "string" && error.code.startsWith("ERR_PARSE_ARGS");
  const message = error instanceof FileError ? error.message
    : argumentError ? "invalid arguments; use --help" : "could not complete the check or write reports";
  process.stderr.write(`claimtrace: ${message}\n`);
  process.exitCode = 2;
}
