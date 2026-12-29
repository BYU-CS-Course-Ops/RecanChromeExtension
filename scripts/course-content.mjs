// Shared by fetch-starter-code.mjs, fetch-instructions.mjs and fetch-test-output.mjs, which run as steps of
// package-release.mjs (see there). The course repo is private, so each step:
//   1. makes a sparse, shallow clone of it in a TEMPORARY folder (only the files that step needs are downloaded),
//   2. works out its index (starter-code.json, ...) from that clone,
//   3. copies just the files the index lists, and the index, into the output folder (default dist/WebRecan/),
//   4. deletes the clone, however the script ends.
// Nothing is left in the repo, and no nested .git folder either.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/BYU-CS-Course-Ops/CS110-course-content.git";
export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where the files go: `--into <folder>`, else dist/WebRecan/ (made if it isn't there). */
export function outputDir() {
  const at = process.argv.indexOf("--into");
  const out = resolve(at > 0 ? process.argv[at + 1] : join(repoRoot, "dist", "WebRecan"));
  mkdirSync(out, { recursive: true });
  return out;
}

export function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/**
 * Sparse, shallow clone of the course repo into a temporary folder, which is removed when the process exits.
 * `name` is the folder the clone gets (e.g. "instructions-source"): the paths the index records are relative to
 * the temporary folder, so they read "instructions-source/canvas/...", the same place they get in the output.
 * Returns { stage, dir, commit }.
 */
export function cloneCourseContent(name, patterns, what) {
  const stage = mkdtempSync(join(tmpdir(), "webrecan-course-"));
  process.on("exit", () => rmSync(stage, { recursive: true, force: true }));
  const dir = join(stage, name);
  const git = (...args) => execFileSync("git", args, { stdio: "inherit" });
  try {
    // Without line-ending conversion, so files are byte-identical on every OS.
    git("-c", "core.autocrlf=false", "clone", "--filter=blob:none", "--no-checkout", "--depth", "1", REPO, dir);
    git("-C", dir, "sparse-checkout", "set", "--no-cone", ...patterns);
    git("-C", dir, "checkout");
  } catch {
    fail(
      `Could not download the CS110 ${what}.\n` +
        "This needs access to the private repo BYU-CS-Course-Ops/CS110-course-content.\n" +
        "If git asked you to sign in, use a GitHub account that is in the BYU-CS-Course-Ops organization;\n" +
        "an 'unauthorized' or 'repository not found' error means the account has no access.\n" +
        "(In the release workflow, check that the COURSE_CONTENT_TOKEN secret can read that repo.)",
    );
  }
  const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"]).toString().trim();
  return { stage, dir, commit };
}

/** Copy the files an index lists (paths relative to `stage`) to the same paths under `out`, then write the index there. */
export function writeIndex({ stage, out, indexName, index, sources }) {
  for (const src of sources) {
    const to = join(out, src);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(stage, src), to);
  }
  writeFileSync(join(out, indexName), JSON.stringify(index, null, 1));
}
