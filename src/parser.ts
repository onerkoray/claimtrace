import { fromMarkdown } from "mdast-util-from-markdown";

/** `range`: offsets of the trimmed published text, for rewriting it in place. */
type Marker = { line: number; text: string | null; range: [number, number] | null };
type Diagnostic = { line: number; code: string; id: string | null };
type MarkdownNode = {
  type: string;
  position?: ReturnType<typeof fromMarkdown>["position"];
  value?: string;
  children?: readonly MarkdownNode[];
};

const startPattern = /^<!-- claim:([a-z][a-z0-9_.-]{0,79}) -->(?![\s\S])/u;
const endMarker = "<!-- /claim -->";

export function parseMarkdown(markdown: string) {
  const markers = new Map<string, Marker[]>();
  const diagnostics: Diagnostic[] = [];
  let active: {
    id: string;
    line: number;
    end: number;
    parent: MarkdownNode | undefined;
    plain: boolean;
  } | undefined;

  function finish(text: string | null, range: [number, number] | null = null) {
    if (!active) return;
    const existing = markers.get(active.id) ?? [];
    existing.push({ line: active.line, text, range: text === null ? null : range });
    markers.set(active.id, existing);
    active = undefined;
  }

  function visit(node: MarkdownNode, parent?: MarkdownNode) {
    if (node.type === "html" && node.position && typeof node.value === "string") {
      const { start, end } = node.position;
      const open = startPattern.exec(node.value);
      if (open?.[1] && end.offset !== undefined) {
        finish(null);
        active = { id: open[1], line: start.line, end: end.offset, parent, plain: true };
      } else if (node.value === endMarker) {
        if (active && active.line === start.line && active.parent === parent && start.offset !== undefined) {
          const raw = markdown.slice(active.end, start.offset);
          const text = raw.trim();
          const from = active.end + (raw.length - raw.trimStart().length);
          finish(active.plain && text && text.length <= 4096 ? text : null, [from, from + text.length]);
        } else {
          diagnostics.push({ line: start.line, code: "unpaired_marker", id: active?.id ?? null });
          finish(null);
        }
      } else if (node.value.startsWith("<!-- claim:") || node.value.startsWith("<!-- /claim")) {
        diagnostics.push({ line: start.line, code: "invalid_marker", id: null });
        finish(null);
      } else if (active && parent === active.parent) {
        active.plain = false;
      }
    } else if (active && parent === active.parent) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (node.type !== "text" || start === undefined || end === undefined
        || markdown.slice(start, end) !== node.value) active.plain = false;
    }
    for (const child of node.children ?? []) visit(child, node);
  }

  visit(fromMarkdown(markdown));
  finish(null);
  return { markers, diagnostics };
}
