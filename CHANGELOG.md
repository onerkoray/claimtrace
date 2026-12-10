# Changelog

## Unreleased

### Changed

- The page follows the korayoner.dev site kit (scripts/kit/): one head with canonical address, theme colours, a favicon set (SVG, ICO, 96 px PNG, touch icon) and a social card (og.png); the family logo tile; a footer with the licence, the source and the other projects. CI checks that the page still matches the kit.

- **Browser playground** (`site/`, `npm run site`, `.github/workflows/pages.yml`): the checker from `src/check.ts` bundled with esbuild, reading the workspace from memory (`site/files.browser.ts` stands in for `src/files.ts`). Edit the example's documents, data and manifest and see each claim's status, the other pages that publish the same field, and the CI verdict; **Fix** applies the same rewrites as `--fix`. The build refuses any Node.js built-in in the bundle.
- **Counts and aggregates.** "3 dil", "1.500 ödünç in 2026" are figures no
  single field holds. `{"kind":"length","pointer":…}` counts a JSON array
  or object; `{"kind":"aggregate","op":…,"column":…,"where":[…]}` computes
  `count`, `sum`, `min`, `max`, `mean` or `count_distinct` over the CSV
  rows matching every condition. Reports name the figure
  (`sum(loans) where year=2026`), claims over the same figure share an
  impact group, and `--fix` rewrites them like any other claim.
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
