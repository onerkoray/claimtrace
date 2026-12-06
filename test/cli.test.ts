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
