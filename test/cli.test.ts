import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, link, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { reportSchema } from "../src/schema.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const examples = fileURLToPath(new URL("../../examples/", import.meta.url));

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "claimtrace-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(examples, root, { recursive: true });
  return root;
}

const run = (root: string, ...args: string[]) => spawnSync(process.execPath, [cli, "--root", root, ...args], {
  encoding: "utf8", timeout: 10000,
});
const report = async (root: string) => reportSchema.parse(JSON.parse(await readFile(join(root, "report.json"), "utf8")));

test("reports the 1.248 → 1.231 change with line, impact and all CI gates", async t => {
  const root = await fixture(t);
  assert.equal(run(root, "--fail-on", "drift").status, 1);
  const output = await report(root);
  assert.deepEqual(output.summary, { ok: 2, stale: 1, format_mismatch: 0, missing_source: 0, warnings: 0 });
  const first = output.results.find(result => result.id === "catalog.total");
  assert.deepEqual(first?.location, { file: "catalog.md", line: 3 });
  assert.equal(first?.published?.text, "1.248");
  assert.equal(first?.current?.text, "1.231");
  assert.deepEqual(output.impact.find(group => group.id === first?.impact.field)?.claims.map(item => item.id), [
    "catalog.total", "about.total",
  ]);
  const html = await readFile(join(root, "report.html"), "utf8");
  assert.match(html, /catalog\.md:3/);
  assert.match(html, /about\.md:3/);
  assert.doesNotMatch(html + JSON.stringify(output), /SOURCE_ROW_MUST_NOT_APPEAR/);
  assert.equal(run(root, "--fail-on", "missing").status, 0);
  assert.equal(run(root, "--fail-on", "any").status, 1);
  assert.equal(run(root, "--fail-on", "none").status, 0);
});

test("flags ambiguous selectors without disclosing CSV row keys or raw values", async t => {
  const root = await fixture(t);
  await writeFile(join(root, "data/editions.csv"),
    "collection,edition_date,note\npublic,2026-11-01,SECRET_A\npublic,2026-11-02,SECRET_B\n");
  assert.equal(run(root, "--fail-on", "missing").status, 1);
  const output = await report(root);
  const edition = output.results.find(result => result.id === "about.edition");
  assert.equal(edition?.status, "missing_source");
  assert.equal(edition?.reason, "csv_row_ambiguous");
  assert.doesNotMatch(JSON.stringify(edition), /SECRET_|"public"/);
});

test("rejects destructive output paths", async t => {
  const root = await fixture(t);
  const original = await readFile(join(root, "data/catalog.json"), "utf8");
  assert.equal(run(root, "--out-json", "data/catalog.json").status, 2);
  assert.equal(run(root, "--out-html", "../outside.html").status, 2);
  assert.equal(await readFile(join(root, "data/catalog.json"), "utf8"), original);
});

test("rejects a report path that aliases an input file through a hard link", async t => {
  const root = await fixture(t);
  const original = join(root, "data/catalog.json");
  const alias = join(root, "alias.json");
  try {
    await link(original, alias);
  } catch (error) {
    if (process.platform === "win32" && error instanceof Error && "code" in error && error.code === "EPERM") {
      t.skip("This Windows sandbox cannot create hard links");
      return;
    }
    throw error;
  }
  assert.equal(run(root, "--out-json", "alias.json").status, 2);
  assert.equal(await readFile(alias, "utf8"), await readFile(original, "utf8"));
});

test("rejects paths that escape through directory links", async t => {
  const root = await fixture(t);
  const outside = await fixture(t);
  try {
    await symlink(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (process.platform === "win32" && error instanceof Error && "code" in error && error.code === "EPERM") {
      t.skip("This Windows sandbox cannot create junctions");
      return;
    }
    throw error;
  }
  assert.equal(run(root, "--out-html", "escape/new.html").status, 2);
  const manifest = JSON.parse(await readFile(join(root, "claimtrace.json"), "utf8"));
  manifest.sources.catalog.path = "escape/data/catalog.json";
  await writeFile(join(root, "claimtrace.json"), JSON.stringify(manifest));
  assert.equal(run(root, "--fail-on", "missing").status, 1);
  assert.equal((await report(root)).results[0]?.reason, "path_outside_root_or_invalid");
});

test("escapes current values in HTML reports and flags unregistered markers", async t => {
  const root = await fixture(t);
  const manifest = JSON.parse(await readFile(join(root, "claimtrace.json"), "utf8"));
  manifest.claims[0].type = "string";
  manifest.claims[0].rule = { kind: "exact" };
  manifest.claims[0].selector.pointer = "/label";
  await writeFile(join(root, "claimtrace.json"), JSON.stringify(manifest));
  await writeFile(join(root, "data/catalog.json"), JSON.stringify({ counts: { records: 1231 }, label: "<script>alert(1)</script>" }));
  await writeFile(join(root, "catalog.md"), "Text <!-- claim:catalog.total -->label<!-- /claim -->\nOther <!-- claim:typo -->ignored<!-- /claim -->\n");
  assert.equal(run(root).status, 1);
  assert.equal((await report(root)).diagnostics[0]?.code, "unknown_marker");
  const html = await readFile(join(root, "report.html"), "utf8");
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("--fix rewrites only the stale value, keeps file mode and passes afterwards", async t => {
  const root = await fixture(t);
  const path = join(root, "catalog.md");
  const before = await readFile(path, "utf8");
  const { chmod, stat } = await import("node:fs/promises");
  if (process.platform !== "win32") await chmod(path, 0o640);
  const result = run(root, "--fix");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixed catalog\.total in catalog\.md/u);
  assert.equal(await readFile(path, "utf8"), before.replace(">1.248<", ">1.231<"));
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o640);
  assert.deepEqual((await report(root)).summary, { ok: 3, stale: 0, format_mismatch: 0, missing_source: 0, warnings: 0 });
  // Nothing left to fix: a second run changes nothing.
  assert.equal(run(root, "--fix").stdout.includes("fixed"), false);
});

test("computed claims check a percentage of two fields and name both in the impact graph", async t => {
  const root = await fixture(t);
  await writeFile(join(root, "data/catalog.json"), JSON.stringify({ counts: { records: 1231, translations: 192 } }));
  const manifest = JSON.parse(await readFile(join(root, "claimtrace.json"), "utf8"));
  manifest.claims.push({
    id: "catalog.share", document: "catalog.md", type: "number",
    compute: { op: "percent", args: [
      { source: "catalog", selector: { kind: "pointer", pointer: "/counts/translations" } },
      { source: "catalog", selector: { kind: "pointer", pointer: "/counts/records" } },
    ] },
    rule: { kind: "formatted_number", fractionDigits: 1 },
  });
  await writeFile(join(root, "claimtrace.json"), JSON.stringify(manifest));
  await writeFile(join(root, "catalog.md"),
    "Katalogda <!-- claim:catalog.total -->1.231<!-- /claim --> kayıt var; çevirilerin payı %<!-- claim:catalog.share -->15,2<!-- /claim -->.\n");
  assert.equal(run(root, "--fail-on", "drift").status, 1);
  const share = (await report(root)).results.find(result => result.id === "catalog.share");
  assert.equal(share?.status, "stale");
  assert.equal(share?.current?.text, "15,6");
  assert.equal(share?.source, "compute:percent");
  assert.equal(run(root, "--fix").status, 0);
  assert.match(await readFile(join(root, "catalog.md"), "utf8"), /%<!-- claim:catalog\.share -->15,6<!-- \/claim -->/u);
  const output = await report(root);
  const field = output.impact.find(group => group.scope === "field" && group.claims.some(c => c.id === "catalog.share")
    && group.claims.some(c => c.id === "catalog.total"));
  assert.ok(field, "the share is in the same-field group as the total it divides by");
});

test("the manifest rejects ambiguous or ill-typed computed claims", async t => {
  const root = await fixture(t);
  const manifest = JSON.parse(await readFile(join(root, "claimtrace.json"), "utf8"));
  const operand = { source: "catalog", selector: { kind: "pointer", pointer: "/counts/records" } };
  for (const claim of [
    { ...manifest.claims[0], compute: { op: "sum", args: [operand, operand] } },
    { id: "x", document: "catalog.md", type: "string", compute: { op: "sum", args: [operand, operand] } },
    { id: "y", document: "catalog.md", type: "number", compute: { op: "difference", args: [operand, operand, operand] } },
    { id: "z", document: "catalog.md", type: "number" },
  ]) {
    await writeFile(join(root, "claimtrace.json"), JSON.stringify({ ...manifest, claims: [claim] }));
    assert.equal(run(root).status, 2, JSON.stringify(claim));
  }
});

test("--scan proposes claims for unmarked numbers outside code and existing markers", async t => {
  const root = await fixture(t);
  await writeFile(join(root, "about.md"), [
    "# Katalog hakkında",
    "",
    "Katalogda <!-- claim:about.total -->1.231<!-- /claim --> kayıt bulunuyor.",
    "Son edisyon <!-- claim:about.edition -->2026-11-01<!-- /claim --> tarihinde hazırlandı.",
    "Kayıtların tamamı (1.231) ve `1.231` kodu; 1231 düz yazıldı; 1.248 eski değer.",
    "",
  ].join("\n"));
  const result = run(root, "--scan");
  assert.equal(result.status, 0, result.stderr);
  const { candidates } = JSON.parse(result.stdout) as { candidates: Array<{ line: number; text: string; claims: Array<{ selector: unknown; thousands?: string }> }> };
  assert.deepEqual(candidates.map(item => [item.line, item.text]), [[5, "1.231"], [5, "1231"]]);
  assert.deepEqual(candidates[0]?.claims[0]?.selector, { kind: "pointer", pointer: "/counts/records" });
  assert.equal(candidates[1]?.claims[0]?.thousands, "");
});

test("report paths in directories that do not exist yet are created inside the root only", async t => {
  const root = await fixture(t);
  const result = run(root, "--out-json", "reports/claims/report.json", "--out-html", "reports/claims/report.html", "--fail-on", "none");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(await readFile(join(root, "reports/claims/report.json"), "utf8")).version, 1);
  assert.equal(run(root, "--out-json", "../escape/report.json").status, 2);
  if (process.platform !== "win32") {
    const outside = await fixture(t);
    const { symlink } = await import("node:fs/promises");
    await symlink(outside, join(root, "link"), "dir");
    const escaped = run(root, "--out-json", "link/new/report.json");
    assert.equal(escaped.status, 2);
    assert.match(escaped.stderr, /unsafe_output_path/u);
  }
});

test("counts and CSV aggregates bind claims to figures no single field holds", async t => {
  const root = await fixture(t);
  await writeFile(join(root, "data/catalog.json"), JSON.stringify({
    counts: { records: 1231 }, languages: ["tr", "de", "fr"], publishers: { a: 1, b: 2 },
  }));
  await writeFile(join(root, "data/loans.csv"),
    "branch,year,loans,title\nmerkez,2026,1200.5,A\nmerkez,2025,800,B\nkadikoy,2026,300,A\nkadikoy,2026,,C\n");
  const manifest = JSON.parse(await readFile(join(root, "claimtrace.json"), "utf8"));
  manifest.sources.loans = { kind: "csv", path: "data/loans.csv", rule: { kind: "formatted_number", fractionDigits: 1 } };
  const claim = (id: string, source: string, selector: object, extra: object = {}) =>
    ({ id, document: "stats.md", source, selector, type: "number", ...extra });
  const where2026 = [{ column: "year", equals: "2026" }];
  manifest.claims.push(
    claim("stats.languages", "catalog", { kind: "length", pointer: "/languages" }),
    claim("stats.publishers", "catalog", { kind: "length", pointer: "/publishers" }),
    claim("stats.rows", "loans", { kind: "aggregate", op: "count" }, { rule: { kind: "exact" } }),
    claim("stats.rows2026", "loans", { kind: "aggregate", op: "count", where: where2026 }, { rule: { kind: "exact" } }),
    claim("stats.loans2026", "loans", { kind: "aggregate", op: "sum", column: "loans", where: where2026 }),
    claim("stats.max", "loans", { kind: "aggregate", op: "max", column: "loans" }),
    claim("stats.mean", "loans", { kind: "aggregate", op: "mean", column: "loans",
      where: [{ column: "branch", equals: "merkez" }] }),
    claim("stats.titles", "loans", { kind: "aggregate", op: "count_distinct", column: "title" }, { rule: { kind: "exact" } }),
  );
  await writeFile(join(root, "claimtrace.json"), JSON.stringify(manifest));
  const marker = (id: string, text: string) => `<!-- claim:${id} -->${text}<!-- /claim -->`;
  await writeFile(join(root, "stats.md"), [
    `Katalog ${marker("stats.languages", "3")} dil, ${marker("stats.publishers", "2")} yayınevi.`,
    `Tabloda ${marker("stats.rows", "4")} satır, 2026'da ${marker("stats.rows2026", "3")}.`,
    `2026'da ${marker("stats.loans2026", "1.500,5")} ödünç; en yüksek ${marker("stats.max", "1.200,5")}.`,
    `Merkezde ortalama ${marker("stats.mean", "1.000,0")}; ${marker("stats.titles", "2")} farklı eser.`,
    "",
  ].join("\n"));
  assert.equal(run(root, "--fail-on", "drift").status, 1);
  const output = await report(root);
  const result = (id: string) => output.results.find(item => item.id === id);
  for (const id of ["stats.languages", "stats.publishers", "stats.rows", "stats.rows2026", "stats.loans2026", "stats.max"]) {
    assert.equal(result(id)?.status, "ok", `${id}: ${JSON.stringify(result(id))}`);
  }
  assert.equal(result("stats.mean")?.status, "stale");
  assert.equal(result("stats.mean")?.current?.text, "1.000,3");
  assert.equal(result("stats.titles")?.status, "stale");
  assert.equal(result("stats.titles")?.current?.text, "3");
  assert.equal(result("stats.loans2026")?.field, "sum(loans) where year=2026");

  // A non-numeric cell or an unknown column is a missing source, not a guess.
  await writeFile(join(root, "data/loans.csv"), "branch,year,loans,title\nmerkez,2026,çok,A\n");
  assert.equal(run(root, "--fail-on", "missing").status, 1);
  assert.equal((await report(root)).results.find(item => item.id === "stats.loans2026")?.reason, "csv_value_not_number");

  // Counts are numbers, aggregates need CSV and a column (except count).
  for (const bad of [
    claim("bad.a", "catalog", { kind: "length", pointer: "/languages" }, { type: "string" }),
    claim("bad.b", "catalog", { kind: "aggregate", op: "count" }),
    claim("bad.c", "loans", { kind: "aggregate", op: "sum" }),
    claim("bad.d", "loans", { kind: "aggregate", op: "count", column: "loans" }),
    claim("bad.e", "loans", { kind: "length", pointer: "/x" }),
  ]) {
    await writeFile(join(root, "claimtrace.json"), JSON.stringify({ ...manifest, claims: [bad] }));
    assert.equal(run(root).status, 2, JSON.stringify(bad));
  }
});
