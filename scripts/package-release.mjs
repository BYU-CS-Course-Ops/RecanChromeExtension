// Builds the folder people load unpacked in Chrome, with everything the extension needs at run time already inside
// it, so nobody has to run the setup scripts or have the repo: dist/WebRecan/ (the release workflow zips it).
//
//   node scripts/setup.mjs [--with-course-content]     (gets Pyodide, the latest recan, and optionally course content)
//   node scripts/package-release.mjs
//
// Only the files the extension actually loads are copied: the extension itself, the vendored Pyodide, the recan source
// that recan-files.json lists, and, if the course-content steps were run, the starter code, instructions and test output
// those indexes point to. No .git folders, tests, or the git-ignored *-source folders in full.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "WebRecan");
const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
const skip = (path) => /__pycache__|\.pyc$|\.DS_Store$/.test(path);

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

rmSync(join(root, "dist"), { recursive: true, force: true });

/** Copy a file or folder of the repo to the same place in the output; stops if it isn't there. */
function copy(path) {
  const from = join(root, path);
  if (!existsSync(from)) fail(`Missing ${path}. Run \`node scripts/setup.mjs\` first.`);
  const to = join(out, path);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, filter: (source) => !skip(source) });
}

for (const path of ["manifest.json", "icons", "src", "shims", "checker", "default-approved-pastes.txt", "vendor/pyodide", "recan-files.json"]) copy(path);

// The recan source: exactly the files recan-files.json lists, and only from the released clone (upstream/), never from
// a local copy made with use-local-recan.mjs.
const recanFiles = read("recan-files.json");
const local = recanFiles.filter(({ src }) => !src.startsWith("upstream/") && !src.startsWith("shims/"));
if (local.length) fail(`recan-files.json points at ${local[0].src}, not at upstream/. Run \`node scripts/setup.mjs\` to rebuild it from the released recan.`);
for (const { src } of recanFiles) copy(src);

// Optional course content, with the files each index points to.
const content = [];
const optional = [
  ["starter-code.json", (index) => index.folders.flatMap((folder) => folder.files.map((file) => file.src))],
  ["instructions.json", (index) => Object.values(index.assignments)],
  ["test-output.json", (index) => Object.values(index.assignments).flatMap((files) => files.map((file) => file.src))],
];
for (const [name, sources] of optional) {
  if (!existsSync(join(root, name))) continue;
  copy(name);
  for (const src of sources(read(name))) copy(src);
  content.push(name.replace(".json", ""));
}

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
