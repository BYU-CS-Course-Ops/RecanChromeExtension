// Builds the folder people load unpacked in Chrome, with everything the extension needs at run time already inside
// it, so nobody has to run the setup scripts or have the repo: dist/WebRecan/ (the release workflow zips it).
//
//   node scripts/setup.mjs                                    (gets Pyodide and the latest recan)
//   node scripts/package-release.mjs [--without-course-content]
//
// Only the files the extension actually loads are copied: the extension itself, the vendored Pyodide, the recan source
// that recan-files.json lists, and the course content: the starter code, instructions and test output, which the
// fetch-starter-code.mjs, fetch-instructions.mjs and fetch-test-output.mjs steps pull from the private course repo into
// temporary folders, copy from, and delete (see course-content.mjs). The course repo needs access (the release workflow
// uses a token); --without-course-content skips those steps for a package without them. Nothing is left in the repo
// except dist/.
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

// Course content: each step puts its files and its index straight into the output folder.
const content = [];
if (!process.argv.includes("--without-course-content")) {
  for (const [script, name] of [["fetch-starter-code.mjs", "starter-code"], ["fetch-instructions.mjs", "instructions"], ["fetch-test-output.mjs", "test-output"]]) {
    try {
      execFileSync(process.execPath, [join(root, "scripts", script), "--into", out], { stdio: "inherit" });
    } catch {
      fail(`${script} failed (see above). Use --without-course-content to package without the course content.`);
    }
    content.push(name);
  }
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
