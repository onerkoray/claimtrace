# ClaimTrace architecture

The CLI validates a versioned manifest, indexes explicitly marked Markdown text
and resolves each claim through a local source adapter. The evaluator compares
the published text with the current scalar. The impact graph indexes source
files and selectors once. Both reporters consume the same validated report.

```mermaid
flowchart LR
  Manifest --> Schema
  Schema --> Parser
  Schema --> Adapters
  Parser --> Evaluator
  Adapters --> Evaluator
  Evaluator --> Graph
  Graph --> Report
  Report --> JSON
  Report --> HTML
```

`schema` owns the manifest and report contracts. `parser` extracts source
positions without rendering Markdown or evaluating code. `adapters` maps formats
to typed scalar values. CI artifacts use the same format adapters with an
explicit artifact kind. A future adapter can use a streaming reader with the
same scalar-selection contract. `evaluator` is independent of I/O.
`graph` groups affected references. `reporters` handles serialization only.

The version 1 manifest declares named sources and unique claim IDs. A claim
links a Markdown file to a source and either a JSON Pointer or a CSV row key
and column. The annotated value in Markdown is the published baseline. The
source is the current value. Settings resolve from claim to source to manifest.

The version 1 report has a summary, per-claim results, diagnostics and impact
groups. Each result carries a bounded published/current value preview,
document location, source field and group IDs. Each group stores related
locations once. CSV row key values are excluded from the report. The source
path and field name are metadata visible in reports.

Paths are relative to the chosen workspace root. Input resolution follows
symlinks only after checking that the canonical destination remains in that
root. Manifest and document contents cannot invoke programs or network
requests. The HTML report escapes data and loads without scripts or assets.
Run the tool on a stable checkout with the permissions of the CI job.
