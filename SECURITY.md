# Security policy

Use the latest released version. Report suspected vulnerabilities privately
to [iletisim@korayoner.dev](mailto:iletisim@korayoner.dev) using a synthetic reproduction. Include the CLI version,
platform, and affected command. Leave credentials and production input out of
the report.

## Data and execution

ClaimTrace reads local JSON, CSV and Markdown. Markdown and manifests cannot
execute code or fetch URLs. Inputs and outputs are resolved inside a local
workspace. Size limits apply before parsing. Output files use exclusive
temporary files and are replaced individually. Each report contains the
selected value preview and schema metadata such as paths and field names.
Avoid attaching reports that contain secrets to a CI run or issue.

Give ClaimTrace a stable checkout and the minimum permissions it needs. The
workspace boundary does not isolate concurrent filesystem changes or protect
secrets placed inside the root from a manifest that can select them.
Review manifests that run in privileged workflows. Untrusted contributions
should run in a checkout with no secrets or write credentials.
