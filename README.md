# ClaimTrace

[![CI](https://github.com/onerkoray/claimtrace/actions/workflows/ci.yml/badge.svg)](https://github.com/onerkoray/claimtrace/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Find published Markdown claims that no longer match their data. ClaimTrace
links each marked claim to a local JSON or CSV field and produces a report
with the published value, current value, location and related pages.

## Run the local demo

Requires Node.js 22.13 or newer.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
node dist/src/cli.js --manifest examples/claimtrace.json --fail-on drift
```

The example exits with code 1 on purpose. Open `examples/report.html` or read
`examples/report.json`. At `catalog.md:3`, the published value is `1.248`,
the source now says `1.231`, and the same-field group also lists `about.md:3`.
The sample includes a CI-style JSON artifact and a separate CSV source.

To install from a local release archive, build it with `npm pack` and install
`claimtrace-0.1.0.tgz` in the consuming project:

```sh
npm install --save-dev --ignore-scripts /path/to/claimtrace-0.1.0.tgz
npm exec --offline -- claimtrace --version
```

Use the installed CLI from that project's root. The npm archive contains the
compiled CLI and the synthetic example files. Installation resolves npm
dependencies. Running the CLI only accesses local files.

## Bind a claim to a source

Put the marker and the literal value inline in a Markdown paragraph:

```md
Katalogda <!-- claim:catalog.total -->1.248<!-- /claim --> kayıt var.
```

The marker ID belongs to one manifest entry and occurs once in its document.
Put both tags on the same line. Mark a plain scalar without emphasis, HTML or
Markdown escapes. Outer whitespace is trimmed. Code fences, inline code, and
raw HTML blocks are outside the marker grammar. ClaimTrace never runs them.

A minimal manifest:

```json
{
  "version": 1,
  "locale": "tr-TR",
  "sources": {
    "catalog": { "kind": "artifact", "format": "json", "path": "data/catalog.json" }
  },
  "claims": [
    {
      "id": "catalog.total",
      "document": "catalog.md",
      "source": "catalog",
      "selector": { "kind": "pointer", "pointer": "/counts/records" },
      "type": "number",
      "rule": { "kind": "formatted_number", "fractionDigits": 0 }
    }
  ]
}
```

| Contract | Supported forms |
| --- | --- |
| Sources | `json`, `csv`, or `artifact` with `format: json\|csv`. Artifacts are files already present on disk. |
| Selectors | JSON Pointer, including the empty root pointer. For CSV, use `{"kind":"row","key":"id","equals":"public","column":"count"}`. A row key must select exactly one row. |
| Types | `number`, `string`, `boolean`, `date`. Dates accept valid ISO calendar days. CSV numbers use decimal syntax with an optional exponent. CSV booleans use `true` or `false`. JSON numbers and booleans use native JSON values. |
| Rules | `{"kind":"exact"}`, `{"kind":"tolerance","absolute":0.01}`, or `{"kind":"formatted_number","fractionDigits":0}`. The latter two require a number. |
| Numeric display | `locale`, `decimal`, and `thousands` can be set on the manifest, source or claim. The closest setting wins. Group placement follows the configured locale. Use an empty `thousands` value to disable grouping. |

`exact` compares normalized values. `tolerance` compares the absolute numeric
difference against the inclusive threshold. `formatted_number` compares the
published text against its expected localized rendering, with the specified
number of fractional digits. It distinguishes a changed displayed value from
a noncanonical spelling of the same value. The numeric implementation uses
finite JavaScript numbers and rejects integers outside the safe integer range.

## CI and reports

```sh
node dist/src/cli.js --root . --manifest claimtrace.json \
  --out-json report.json --out-html report.html --fail-on any
```

With `--root` omitted, paths are relative to the manifest's directory.
With it set, relative paths including `--manifest` resolve from the selected
root. Output directories must already exist. The CLI refuses to overwrite
an input or to write both reports to the same file.

- `drift` fails on stale values, format mismatches and document marker warnings.
- `missing` fails on missing, unreadable, invalid or ambiguous source values.
- `any` (default) applies both checks. `none` writes reports without failing on findings.
- Exit code `0` passes, `1` indicates a CI finding, and `2` indicates a usage, manifest or report I/O error.

The JSON report uses version 1. Its `results` carry `ok`, `stale`,
`format_mismatch` or `missing_source`, along with a reason code. Claims with no
locatable marker get `location.line: null`. Shared-source and same-selector
groups list claim IDs and file locations. Both reports show the published
and selected values as previews capped at 120 characters. Share the output
only when the selected values and source metadata can be disclosed.

## Project boundaries

The CLI is local and makes no network requests. It uses explicit selectors
and reports duplicate JSON keys or CSV matches rather than choosing one.
It supports manifests up to 256 KiB, Markdown files up to 2 MiB and sources
up to 8 MiB. The first adapters parse whole files under those limits. See
[architecture](ARCHITECTURE.md) for the modular data flow and the
[security policy](SECURITY.md) for report handling and CI permissions.

For a consumer that needs to run CI before ClaimTrace is published, run
`node scripts/stage-consumer.mjs <consumer-root>` from this repository.
It stages the TypeScript source, build settings and npm lockfile in
`tools/claimtrace` inside the consumer. Review the staged files as part of
any consumer update.
