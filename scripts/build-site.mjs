// Assembles the browser playground in _site/: site/*.html|css|js, the fonts,
// the example workspace, and site/engine.ts bundled with esbuild, with
// src/files.ts (Node.js file system) swapped for site/files.browser.ts.
import { build } from "esbuild";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const out = "_site";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of ["index.html", "robots.txt", "sitemap.xml", "style.css", "app.js", "theme.js", "kit.css", "favicon.svg", "favicon.ico", "favicon-96.png", "apple-touch-icon.png", "og.png"]) cpSync(`site/${name}`, `${out}/${name}`);
cpSync("site/fonts", `${out}/fonts`, { recursive: true });
await build({
  entryPoints: ["site/engine.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "eof",
  outfile: `${out}/engine.js`,
  plugins: [{
    name: "memory-files",
    setup(b) {
      b.onResolve({ filter: /\/files\.js$/ }, args => args.importer.includes("/src/") ? { path: join(process.cwd(), "site/files.browser.ts") } : undefined);
      // csv-parse's self-contained browser build (it brings its own Buffer).
      b.onResolve({ filter: /^csv-parse\/sync$/ }, () => ({ path: join(process.cwd(), "node_modules/csv-parse/dist/esm/sync.js") }));
      b.onResolve({ filter: /^node:/ }, args => ({ errors: [{ text: `${args.path} imported by ${relative(process.cwd(), args.importer)} cannot run in a browser` }] }));
    },
  }],
});
// The example workspace the page opens with.
const files = {};
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else files[relative("examples", path).replaceAll("\\", "/")] = readFileSync(path, "utf8");
  }
};
walk("examples");
writeFileSync(`${out}/example.json`, `${JSON.stringify(files)}\n`);
console.log(`${out}/ assembled (${Object.keys(files).length} example files)`);
