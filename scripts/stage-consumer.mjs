import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));
const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length) throw new Error("Usage: node scripts/stage-consumer.mjs <consumer-root>");
const destination = resolve(directory, "tools", "claimtrace");
if (destination === resolve(source)) throw new Error("A consumer directory is required");

const metadata = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
const config = JSON.parse(await readFile(join(source, "tsconfig.json"), "utf8"));
metadata.scripts = { build: metadata.scripts.build, typecheck: metadata.scripts.typecheck };
config.include = ["src/**/*.ts"];

await mkdir(destination, { recursive: true });
await cp(join(source, "src"), join(destination, "src"), { recursive: true });
await cp(join(source, "package-lock.json"), join(destination, "package-lock.json"));
await writeFile(join(destination, "package.json"), JSON.stringify(metadata, null, 2) + "\n");
await writeFile(join(destination, "tsconfig.json"), JSON.stringify(config, null, 2) + "\n");
console.log(`Staged ClaimTrace ${metadata.version} in ${destination}`);
