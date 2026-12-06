import { visit } from "jsonc-parser";

export class DuplicateJsonKey extends Error {}

export function readJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  const objects: Set<string>[] = [];
  visit(text, {
    onObjectBegin: () => { objects.push(new Set()); },
    onObjectEnd: () => { objects.pop(); },
    onObjectProperty: key => {
      const keys = objects.at(-1);
      if (keys?.has(key)) throw new DuplicateJsonKey();
      keys?.add(key);
    },
  });
  return parsed;
}
