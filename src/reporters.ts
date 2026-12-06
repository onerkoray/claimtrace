import type { Report, Result } from "./schema.js";

const labels: Record<Result["status"], string> = {
  ok: "Current",
  stale: "Stale",
  format_mismatch: "Format mismatch",
  missing_source: "Missing source",
};

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function location({ file, line }: Result["location"]) {
  return line === null ? file : `${file}:${line}`;
}

export function jsonReport(report: Report) {
  return JSON.stringify(report, null, 2) + "\n";
}

export function htmlReport(report: Report) {
  const groups = new Map(report.impact.map(group => [group.id, group]));
  const rows = report.results.map(result => {
    const sourceGroup = groups.get(result.impact.source);
    const fieldGroup = groups.get(result.impact.field);
    const links = [sourceGroup, fieldGroup].map(group => {
      if (!group || group.claims.length < 2) return "";
      const text = group.scope === "field" ? "Same field" : "Same source";
      return `<a href="#${escape(group.id)}">${text} · ${group.claims.length - 1}</a>`;
    }).filter(Boolean).join(" · ");
    return `<tr>
      <th scope="row">${escape(result.id)}<small>${escape(location(result.location))}</small></th>
      <td><span class="${result.status}">${labels[result.status]}</span><small>${escape(result.reason)}</small></td>
      <td class="value">${result.published ? escape(result.published.text) : "—"}</td>
      <td class="value">${result.current ? escape(result.current.text) : "—"}</td>
      <td>${escape(result.source)}<small>${escape(result.field || "(root)")}</small>${links}</td>
    </tr>`;
  }).join("\n");
  const impact = report.impact.filter(group => group.claims.length > 1).map(group => `
    <details id="${escape(group.id)}"><summary>${group.scope === "field" ? "Shared field" : "Shared source"} · ${group.claims.length} claims</summary>
      <ul>${group.claims.map(claim => `<li>${escape(claim.id)} · ${escape(location(claim.location))}</li>`).join("")}</ul>
    </details>`).join("\n");
  const diagnostics = report.diagnostics.map(item => `<li>${escape(location(item.location))} · ${escape(item.code)}${item.id ? ` · ${escape(item.id)}` : ""}</li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>ClaimTrace report</title>
  <style>
    :root { color-scheme: light; font-family: system-ui, sans-serif; color: #182230; background: #f5f7fa; }
    body { margin: 0; }
    main { max-width: 70rem; margin: auto; padding: 2rem 1rem; }
    h1 { margin: 0; }
    h2 { font-size: 1.15rem; }
    dl { display: flex; gap: .75rem; flex-wrap: wrap; }
    dl div, details { background: #fff; border: 1px solid #d9e1eb; border-radius: .5rem; padding: .7rem; }
    dd { margin: .2rem 0 0; font-weight: 700; }
    .table { overflow-x: auto; background: #fff; border: 1px solid #d9e1eb; border-radius: .5rem; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; vertical-align: top; padding: .75rem; border-bottom: 1px solid #e4e9f0; overflow-wrap: anywhere; }
    small { display: block; color: #4f6075; margin-top: .25rem; }
    details { margin: .5rem 0; }
    .value { white-space: pre-wrap; }
    .ok { color: #126140; }
    .stale, .format_mismatch, .missing_source { color: #923f22; }
  </style>
</head>
<body><main>
  <h1>ClaimTrace report</h1>
  <dl>${Object.entries(report.summary).map(([key, count]) => `<div><dt>${escape(key.replaceAll("_", " "))}</dt><dd>${count}</dd></div>`).join("")}</dl>
  <h2>Claims</h2>
  <div class="table"><table>
    <thead><tr><th scope="col">Claim</th><th scope="col">Status</th><th scope="col">Published</th><th scope="col">Current</th><th scope="col">Source and impact</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  ${impact ? `<h2>Related claims</h2>${impact}` : ""}
  ${diagnostics ? `<h2>Warnings</h2><ul>${diagnostics}</ul>` : ""}
</main></body></html>\n`;
}
