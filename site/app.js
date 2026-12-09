// ClaimTrace playground. engine.js is the ClaimTrace checker (src/check.ts)
// bundled for the browser, reading the workspace from memory instead of disk.
import { analyse, MemoryFiles } from './engine.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const STATUS = { ok: ['✓', 'Holds'], stale: ['~', 'Stale'], format_mismatch: ['~', 'Format'], missing_source: ['×', 'No data'] };
const MANIFEST = 'claimtrace.json';
const S = { files: new Map(), example: null, open: null, sel: null, out: null, error: null, run: 0 };

async function check() {
  const run = ++S.run;
  try {
    const out = await analyse(new MemoryFiles(new Map(S.files)), MANIFEST);
    if (run !== S.run) return;
    S.out = out; S.error = null;
  } catch (e) {
    if (run !== S.run) return;
    S.out = null; S.error = e?.code || String(e?.message || e);
  }
  render();
}
let timer;
const recheck = () => { clearTimeout(timer); timer = setTimeout(check, 200); };

function group(path) { return path === MANIFEST ? 'Manifest' : path.endsWith('.md') ? 'Documents' : 'Data'; }
function renderFiles() {
  const per = {};
  for (const r of S.out?.report.results ?? []) { const f = r.location.file; per[f] ??= { n: 0, bad: 0, stale: 0 }; per[f].n++; if (r.status === 'missing_source') per[f].bad++; else if (r.status !== 'ok') per[f].stale++; }
  let html = '', last = '';
  for (const path of [...S.files.keys()].sort((a, b) => ['Documents', 'Data', 'Manifest'].indexOf(group(a)) - ['Documents', 'Data', 'Manifest'].indexOf(group(b)) || a.localeCompare(b))) {
    if (group(path) !== last) { last = group(path); html += `<h4>${last}</h4>`; }
    const p = per[path];
    html += `<button data-file="${esc(path)}" aria-current="${path === S.open}"><span>${esc(path)}</span>${p ? `<span class="n ${p.bad ? 'bad' : p.stale ? 'stale' : ''}">${p.stale + p.bad ? `${p.stale + p.bad}/${p.n}` : `${p.n} ✓`}</span>` : ''}</button>`;
  }
  $('files').innerHTML = html;
}
function openFile(path, line) {
  S.open = path;
  const ed = $('ed');
  ed.value = S.files.get(path) ?? '';
  $('ed-name').textContent = path;
  $('ed-hint').textContent = group(path) === 'Documents' ? 'Markdown: claims are marked <!-- claim:id -->value<!-- /claim -->'
    : group(path) === 'Data' ? 'The data the claims point at: change a value and watch the claims' : 'Which field each claim reads, and how numbers are formatted';
  renderFiles();
  if (line) {
    const lines = ed.value.split('\n');
    const start = lines.slice(0, line - 1).reduce((a, l) => a + l.length + 1, 0);
    ed.focus({ preventScroll: true }); ed.setSelectionRange(start, start + (lines[line - 1] ?? '').length);
    ed.scrollTop = Math.max(0, (line - 4) * 22);
  }
}

function render() {
  renderFiles();
  const s = S.out?.report.summary;
  const fixes = S.out?.fixes ?? [];
  $('fix').disabled = !fixes.length;
  $('fix').textContent = fixes.length ? `Fix ${fixes.length} value${fixes.length === 1 ? '' : 's'}` : 'Nothing to fix';
  if (S.error) {
    $('kpis').innerHTML = `<div class="kpi verdict error"><div class="l">Check</div><b>× Could not run</b><small>${esc(S.error)}</small></div>`;
    $('results').innerHTML = `<div class="sec"><h4>The workspace could not be checked</h4><p class="err">${esc(S.error)}</p><p class="help" style="margin-top:10px">The CLI exits 2 on this: usually invalid JSON in <code>${MANIFEST}</code> or a path that does not exist. <b>Reset example</b> restores the files.</p></div>`;
    return;
  }
  const failing = s.stale + s.format_mismatch + s.missing_source + s.warnings;
  const kpi = (title, n, sub) => `<div class="kpi"><div class="l">${title}</div><b>${n}</b><small>${sub}</small></div>`;
  $('kpis').innerHTML = `<div class="kpi verdict ${failing ? 'fail' : 'pass'}"><div class="l">CI with <code>--fail-on any</code></div><b>${failing ? `~ Fails · ${failing} to review` : '✓ Passes'}</b><small>${s.ok + s.stale + s.format_mismatch + s.missing_source} claims checked</small></div>`
    + kpi('<span class="status s-ok"><i>✓</i>Holds</span>', s.ok, 'published = current')
    + kpi('<span class="status s-stale"><i>~</i>Stale</span>', s.stale, 'the data moved')
    + kpi('<span class="status s-format_mismatch"><i>~</i>Format</span>', s.format_mismatch, 'same value, wrong notation')
    + kpi('<span class="status s-missing_source"><i>×</i>No data</span>', s.missing_source, `${s.warnings} warning${s.warnings === 1 ? '' : 's'}`);
  const { results, impact, diagnostics } = S.out.report;
  const order = { missing_source: 0, stale: 1, format_mismatch: 2, ok: 3 };
  const sorted = [...results].sort((a, b) => order[a.status] - order[b.status] || a.id.localeCompare(b.id));
  if (!S.sel || !results.some((r) => r.id === S.sel)) S.sel = sorted[0]?.id;
  const also = (r) => {
    const g = impact.find((i) => i.id === r.impact?.field);
    return (g?.claims ?? []).filter((c) => c.id !== r.id).map((c) => `${c.location.file}:${c.location.line}`);
  };
  $('results').innerHTML = `<div class="sec"><h4>Claims</h4>${sorted.map((r) => {
    const [g, w] = STATUS[r.status];
    const others = also(r);
    return `<button class="claim" data-id="${esc(r.id)}" data-file="${esc(r.location.file)}" data-line="${r.location.line}" aria-current="${r.id === S.sel}">
      <span class="status s-${r.status}"><i>${g}</i>${w}</span><span class="id">${esc(r.id)}</span>
      <span class="where">${esc(r.location.file)}:${r.location.line} · ${esc(r.source)} ${esc(r.field)}</span>
      <span class="vals">${r.status === 'ok' ? `<span class="to">${esc(r.published?.text)}</span>` : `<span class="from">${esc(r.published?.text ?? '—')}</span> → <span class="to">${esc(r.current?.text ?? '—')}</span>`}</span>
      ${others.length ? `<span class="impact">Same field also published in ${others.map(esc).join(', ')}</span>` : ''}</button>`;
  }).join('') || '<p class="help">No claims yet. Mark one in a document.</p>'}</div>
    ${diagnostics.length ? `<div class="sec"><h4>Warnings</h4>${diagnostics.map((d) => `<div class="diag">${esc(d.code)}${d.id ? ` · ${esc(d.id)}` : ''} · ${esc(d.location.file)}:${d.location.line}</div>`).join('')}</div>` : ''}
    <div class="sec"><h4>Try it</h4><p class="help">Change <code>"records": 1231</code> in <code>data/catalog.json</code> and both pages that publish it turn stale; <b>Fix</b> rewrites them in the locale the manifest sets (<code>tr-TR</code>: <code>1.248</code>). Write the current value without its thousands separator (<code>1248</code>) and the claim is flagged as a format mismatch instead.</p>
      <p class="help">A claim is a marked span in Markdown, named in the manifest with the field it repeats:</p>
      <pre class="code">&lt;!-- claim:catalog.total --&gt;1.248&lt;!-- /claim --&gt;</pre>
      <p class="help" style="margin-top:10px">In CI: <code>npx claimtrace --manifest claimtrace.json</code> exits 1 when a claim went stale.</p></div>`;
}

$('files').addEventListener('click', (e) => { const b = e.target.closest('[data-file]'); if (b) openFile(b.dataset.file); });
$('results').addEventListener('click', (e) => {
  const c = e.target.closest('.claim'); if (!c) return;
  S.sel = c.dataset.id;
  for (const x of document.querySelectorAll('.claim')) x.setAttribute('aria-current', String(x === c));
  openFile(c.dataset.file, +c.dataset.line);
});
$('ed').addEventListener('input', () => { S.files.set(S.open, $('ed').value); recheck(); });
$('fix').addEventListener('click', async () => {
  const byDoc = new Map();
  for (const f of S.out?.fixes ?? []) (byDoc.get(f.document) ?? byDoc.set(f.document, []).get(f.document)).push(f);
  for (const [doc, list] of byDoc) {
    let text = S.files.get(doc);
    for (const f of list.sort((a, b) => b.range[0] - a.range[0])) text = text.slice(0, f.range[0]) + f.text + text.slice(f.range[1]);
    S.files.set(doc, text);
  }
  openFile(S.open); await check();
});
$('reset').addEventListener('click', () => { S.files = new Map(Object.entries(S.example)); openFile('catalog.md'); check(); });
$('theme').addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('claimtrace-theme', t); } catch { /* storage unavailable */ }
});

try {
  S.example = await (await fetch('example.json')).json();
  S.files = new Map(Object.entries(S.example));
  openFile('catalog.md');
  await check();
} catch (e) { $('results').innerHTML = `<p class="err">${esc(e)}</p>`; }
