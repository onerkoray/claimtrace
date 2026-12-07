import { z } from "zod";

const id = z.string().regex(/^[a-z][a-z0-9_.-]{0,79}(?![\s\S])/u);
const path = z.string().min(1).max(512);
const ruleSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("exact") }),
  z.strictObject({ kind: z.literal("tolerance"), absolute: z.number().finite().nonnegative() }),
  z.strictObject({
    kind: z.literal("formatted_number"),
    fractionDigits: z.number().int().min(0).max(15).default(0),
  }),
]);
const separator = z.string().max(1).refine(value => !/[\p{L}\p{N}\p{Cc}\p{Cf}_+\-]/u.test(value));
const options = {
  locale: z.string().min(1).max(64).optional(),
  decimal: separator.min(1).optional(),
  thousands: separator.optional(),
  rule: ruleSchema.optional(),
};
const sourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("json"), path, ...options }),
  z.strictObject({ kind: z.literal("csv"), path, ...options }),
  z.strictObject({ kind: z.literal("artifact"), format: z.enum(["json", "csv"]), path, ...options }),
]);
const jsonPointer = z.string().max(512).regex(/^(?:\/(?:[^~]|~[01])*)?$/u);
const csvColumn = z.string().min(1).max(128);
export const aggregates = ["count", "sum", "min", "max", "mean", "count_distinct"] as const;
const selectorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("pointer"), pointer: jsonPointer }),
  /** Number of elements of a JSON array, or members of an object. */
  z.strictObject({ kind: z.literal("length"), pointer: jsonPointer }),
  /** A figure over the CSV rows that match every `where` condition. */
  z.strictObject({
    kind: z.literal("aggregate"),
    op: z.enum(aggregates),
    column: csvColumn.optional(),
    where: z.array(z.strictObject({ column: csvColumn, equals: z.string().max(512) })).max(8).optional(),
  }).superRefine((selector, context) => {
    if ((selector.op === "count") === (selector.column !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["column"],
        message: selector.op === "count" ? "count takes no column" : `${selector.op} needs a column`,
      });
    }
  }),
  z.strictObject({
    kind: z.literal("row"),
    key: z.string().min(1).max(128),
    equals: z.string().max(512),
    column: z.string().min(1).max(128),
  }),
]);
const valueType = z.enum(["number", "string", "boolean", "date"]);
const operand = z.strictObject({ source: id, selector: selectorSchema });
export const operations = ["sum", "difference", "product", "ratio", "percent"] as const;
const computeSchema = z.strictObject({
  op: z.enum(operations),
  args: z.array(operand).min(2).max(20),
}).superRefine((compute, context) => {
  if (["difference", "ratio", "percent"].includes(compute.op) && compute.args.length !== 2) {
    context.addIssue({ code: "custom", path: ["args"], message: `${compute.op} takes exactly two operands` });
  }
});
const claimSchema = z.strictObject({
  id,
  document: path,
  /** A single field: `source` and `selector`. */
  source: id.optional(),
  selector: selectorSchema.optional(),
  /** Or a number derived from several fields, e.g. a percentage. */
  compute: computeSchema.optional(),
  type: valueType,
  ...options,
});

export const manifestSchema = z.strictObject({
  version: z.literal(1),
  sources: z.record(id, sourceSchema),
  claims: z.array(claimSchema).min(1).max(5000),
  ...options,
}).superRefine((manifest, context) => {
  const seen = new Set<string>();
  for (const [index, claim] of manifest.claims.entries()) {
    const path = ["claims", index];
    if (seen.has(claim.id)) context.addIssue({ code: "custom", path, message: "Duplicate claim ID" });
    seen.add(claim.id);
    const single = claim.source !== undefined && claim.selector !== undefined;
    if (single === (claim.compute !== undefined) || (!single && (claim.source !== undefined || claim.selector !== undefined))) {
      context.addIssue({ code: "custom", path, message: "A claim needs either source and selector, or compute" });
      continue;
    }
    if (claim.selector && ["length", "aggregate"].includes(claim.selector.kind) && claim.type !== "number") {
      context.addIssue({ code: "custom", path, message: "Counts and aggregates have type number" });
    }
    if (claim.compute && claim.type !== "number") {
      context.addIssue({ code: "custom", path, message: "Computed claims have type number" });
    }
    let valid = true;
    for (const item of operandsOf(claim)) {
      const source = Object.hasOwn(manifest.sources, item.source) ? manifest.sources[item.source] : undefined;
      if (!source) {
        context.addIssue({ code: "custom", path, message: "Unknown source" });
        valid = false;
      } else if ((sourceFormat(source) === "json") !== ["pointer", "length"].includes(item.selector.kind)) {
        context.addIssue({ code: "custom", path, message: "Selector does not match source format" });
      }
    }
    if (!valid) continue;
    const source = manifest.sources[operandsOf(claim)[0]?.source ?? ""];
    try {
      const settings = resolveSettings(manifest, source, claim);
      if (claim.type !== "number" && settings.rule.kind !== "exact") {
        throw new Error("Numeric rules require type number");
      }
    } catch (error) {
      context.addIssue({ code: "custom", path, message: error instanceof Error ? error.message : "Invalid settings" });
    }
  }
});

export type Manifest = z.infer<typeof manifestSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type Selector = z.infer<typeof selectorSchema>;
export type ValueType = z.infer<typeof valueType>;
export type Rule = z.infer<typeof ruleSchema>;
export type Operand = z.infer<typeof operand>;
export type Compute = z.infer<typeof computeSchema>;

/** The fields a claim reads, in order. */
export function operandsOf(claim: Claim): Operand[] {
  if (claim.compute) return claim.compute.args;
  return claim.source !== undefined && claim.selector !== undefined
    ? [{ source: claim.source, selector: claim.selector }] : [];
}
type OptionValues = {
  locale?: string | undefined;
  decimal?: string | undefined;
  thousands?: string | undefined;
  rule?: Rule | undefined;
};

export function sourceFormat(source: Source) {
  return source.kind === "artifact" ? source.format : source.kind;
}

export function resolveSettings(
  manifest: OptionValues,
  source: Source | undefined,
  claim: OptionValues,
) {
  const locale = claim.locale ?? source?.locale ?? manifest.locale ?? "en-US";
  if (!Intl.NumberFormat.supportedLocalesOf(locale).length) throw new Error("Unsupported number locale");
  const parts = new Intl.NumberFormat(locale, { numberingSystem: "latn" }).formatToParts(12345.6);
  const decimal = claim.decimal ?? source?.decimal ?? manifest.decimal ?? parts.find(part => part.type === "decimal")?.value ?? ".";
  const thousands = claim.thousands ?? source?.thousands ?? manifest.thousands ?? parts.find(part => part.type === "group")?.value ?? ",";
  if (decimal === thousands) throw new Error("Decimal and thousands separators must differ");
  return { locale, decimal, thousands, rule: claim.rule ?? source?.rule ?? manifest.rule ?? { kind: "exact" } as const };
}

export type Settings = ReturnType<typeof resolveSettings>;
const statusSchema = z.enum(["ok", "stale", "format_mismatch", "missing_source"]);
const location = z.strictObject({ file: path, line: z.number().int().positive().nullable() });
const summaryValue = z.strictObject({ text: z.string().max(120), truncated: z.boolean() });
const result = z.strictObject({
  id,
  location,
  source: path,
  field: z.string().max(512),
  status: statusSchema,
  reason: z.string().min(1).max(80),
  published: summaryValue.nullable(),
  current: summaryValue.nullable(),
  impact: z.strictObject({ source: z.string(), field: z.string() }),
});

export const reportSchema = z.strictObject({
  version: z.literal(1),
  summary: z.strictObject({
    ok: z.number().int().nonnegative(),
    stale: z.number().int().nonnegative(),
    format_mismatch: z.number().int().nonnegative(),
    missing_source: z.number().int().nonnegative(),
    warnings: z.number().int().nonnegative(),
  }),
  results: z.array(result),
  diagnostics: z.array(z.strictObject({ location, code: z.string(), id: id.nullable() })),
  impact: z.array(z.strictObject({
    id: z.string(),
    scope: z.enum(["source", "field"]),
    claims: z.array(z.strictObject({ id, location })),
  })),
});

export type Report = z.infer<typeof reportSchema>;
export type Result = z.infer<typeof result>;
export type Location = z.infer<typeof location>;
export type Status = z.infer<typeof statusSchema>;
