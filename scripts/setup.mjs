// One command for first-time setup AND for picking up a new upstream release.
// Safe to re-run: Pyodide is only downloaded once, upstream is `git pull`ed.
//
//   node scripts/setup.mjs
//
// This gets what the extension needs to run from this folder: Pyodide, the latest recan, and the list of recan's files.
// The course content (starter code, instructions, test output) isn't part of it: it is pulled from the private course
// repo, bundled, and removed again by scripts/package-release.mjs.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const run = (script) => execFileSync(process.execPath, [join(here, script)], { stdio: "inherit" });

if (process.argv.length > 2) {
  console.error(`Unknown argument: ${process.argv.slice(2).join(" ")}\nUsage: node scripts/setup.mjs`);
  process.exit(2);
}

for (const script of ["vendor-pyodide.mjs", "fetch-upstream.mjs", "list-recan-files.mjs"]) run(script);
