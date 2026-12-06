import { chmod, stat } from "node:fs/promises";
import type { Fix } from "./check.js";
import { FileError, LocalFiles, writeAtomic } from "./files.js";

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

export interface Applied {
  document: string;
  claims: string[];
}

/**
 * Rewrite stale claim values in place. Only the text between a claim's
 * markers changes; a document whose bytes no longer match what was checked
 * is left alone.
 */
export async function applyFixes(files: LocalFiles, fixes: readonly Fix[]): Promise<Applied[]> {
  const byDocument = new Map<string, Fix[]>();
  for (const fix of fixes) byDocument.set(fix.document, [...(byDocument.get(fix.document) ?? []), fix]);
  const applied: Applied[] = [];
  for (const [document, items] of byDocument) {
    const canonical = await files.inputIdentity(document);
    const original = await files.read(document, MAX_DOCUMENT_BYTES, canonical);
    const ordered = [...items].sort((a, b) => b.range[0] - a.range[0]);
    if (ordered.some(fix => original.slice(fix.range[0], fix.range[1]) !== fix.published)) {
      throw new FileError(`document_changed_during_fix: ${document}`);
    }
    let text = original;
    for (const fix of ordered) text = text.slice(0, fix.range[0]) + fix.text + text.slice(fix.range[1]);
    const mode = (await stat(canonical)).mode & 0o777;
    await writeAtomic(canonical, text);
    await chmod(canonical, mode);
    applied.push({ document, claims: items.map(fix => fix.id) });
  }
  return applied;
}
