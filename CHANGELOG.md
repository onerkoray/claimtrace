# Changelog

## Unreleased

- Report paths may name directories that do not exist yet; they are created,
  inside the root only. Before, the run stopped with "could not complete the
  check or write reports".

## 0.2.0

- **Computed claims.** A claim can derive its value from several fields with
  `compute: { op, args }` (`sum`, `difference`, `product`, `ratio`,
  `percent`), so "15,6 %" is checked against the two counts it divides.
  Every operand joins the impact graph.
- **`--fix`.** Rewrites stale and misformatted values between their markers,
  in the document's own number style (the rule's digits, or the published
  fraction digits and grouping), preserves the file mode, refuses values that
  would need Markdown escaping, then reports on the fixed state.
- **`--scan`.** Lists unmarked numbers in the manifest's documents that equal
  a source value in some rendering (grouped or not, 0–2 decimals), outside
  code and existing markers, as ready-to-paste claim suggestions.

## 0.1.0

- Validate explicit Markdown claims against local JSON, CSV and CI artifacts.
- Compare typed scalars with exact, tolerance and localized-number rules.
- Report document line numbers, published and current values, and shared-source
  or shared-field impact in JSON and standalone HTML.
- Configure CI failure behavior for drift and missing data.
- Include a synthetic demo and support staging a locked source snapshot in a
  consumer repository before the package is available in a registry.
