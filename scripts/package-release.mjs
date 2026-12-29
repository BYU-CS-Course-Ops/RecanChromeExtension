// Builds the folder people load unpacked in Chrome, with everything the extension needs at run time already inside
// it, so nobody has to run any setup or have the repo: dist/WebRecan/ (the release workflow zips it).
//
//   node scripts/package-release.mjs [--without-course-content]
//
// It does everything, in order:
//   1. gets what the extension runs on: Pyodide (vendor-pyodide.mjs), the latest recan (fetch-upstream.mjs) and the list
//      of recan's files (list-recan-files.mjs). These land in vendor/, upstream/ and recan-files.json, which the tests
//      and loading this repo folder directly in Chrome use too, so running this is also how you set those up;
//   2. copies only the files the extension loads: the extension itself, Pyodide, and the recan source recan-files.json lists;
//   3. pulls the course content (starter code, instructions, test output) from the private course repo into a temporary
//      folder, copies what it needs, and deletes it (course-content.mjs); --without-course-content skips this step, which
//      is also what to use without access to that repo.
// No .git folders, tests, or anything else. Nothing is left in the repo except dist/ and the three folders above.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchCourseContent } from "./course-content.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "WebRecan");
const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
const skip = (path) => /__pycache__|\.pyc$|\.DS_Store$/.test(path);

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

// 1. what the extension runs on (each step skips what it already has, and fetch-upstream pulls the latest recan)
for (const script of ["vendor-pyodide.mjs", "fetch-upstream.mjs", "list-recan-files.mjs"]) {
  execFileSync(process.execPath, [join(root, "scripts", script)], { stdio: "inherit" });
}

rmSync(join(root, "dist"), { recursive: true, force: true });

/** Copy a file or folder of the repo to the same place in the output; stops if it isn't there. */
function copy(path) {
  const from = join(root, path);
  if (!existsSync(from)) fail(`Missing ${path}.`);
  const to = join(out, path);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, filter: (source) => !skip(source) });
}

// 2. the files the extension loads
for (const path of ["manifest.json", "icons", "src", "shims", "checker", "default-approved-pastes.txt", "vendor/pyodide", "recan-files.json"]) copy(path);

// The recan source: exactly the files recan-files.json lists.
const recanFiles = read("recan-files.json");
for (const { src } of recanFiles) copy(src);

// 3. the course content
const content = process.argv.includes("--without-course-content") ? [] : fetchCourseContent(out);

const extensionVersion = read("manifest.json").version;
const recanVersion = readFileSync(join(root, "upstream", "recan", "VERSION"), "utf8").trim();
let recanCommit = "";
try {
  recanCommit = execFileSync("git", ["-C", join(root, "upstream"), "rev-parse", "--short", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
} catch {
  // not a git checkout: fine
}
writeFileSync(
  join(out, "build-info.txt"),
  `WebRecan ${extensionVersion}\nrecan ${recanVersion}${recanCommit ? ` (${recanCommit})` : ""}\ncourse content: ${content.length ? content.join(", ") : "none"}\n`,
);

const zipName = `WebRecan-${extensionVersion}-recan-${recanVersion}.zip`;
console.log(`packaged dist/WebRecan/: WebRecan ${extensionVersion}, recan ${recanVersion}${recanCommit ? ` (${recanCommit})` : ""}, course content: ${content.length ? content.join(", ") : "none"}`);
console.log(`zip it with: cd dist/WebRecan && zip -qr ../${zipName} .`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `zip_name=${zipName}\nextension_version=${extensionVersion}\nrecan_version=${recanVersion}\n`);
}
