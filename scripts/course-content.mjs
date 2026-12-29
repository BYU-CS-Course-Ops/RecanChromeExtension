// Pulls the course content the extension uses out of the private BYU-CS-Course-Ops/CS110-course-content repo:
//
//   starter code   each assignment's starter .py files, so a recording can be checked against them (what the autograder does)
//                  -> starter-code.json
//   instructions   each assignment's instructions.md, passed to recan as --approved-pastes, so pasting the sample output
//                  from the instructions is approved -> instructions.json
//   test output    each assignment's expected test output (dialog files and *.expected* files), approved the same way,
//                  because Gradescope shows it to students -> test-output.json
//
// It makes one sparse, shallow clone of the repo in a TEMPORARY folder (only the files these steps need are downloaded,
// not the 500+ MB repo), works out the three indexes from it, copies just the files the indexes list, plus the indexes,
// into the output folder (default dist/WebRecan/), and deletes the clone however the script ends. Nothing is left in the
// repo, and no nested .git folder either. package-release.mjs runs this; it can also be run on its own:
//
//   node scripts/course-content.mjs [--into <folder>]
//
// An assignment's id is its folder relative to canvas/ (the same id in all three indexes). Labs are skipped: students
// don't submit them, so they never have recordings to check. The extension picks an assignment from its starter files and
// looks up the instructions and test output for it. Needs access to the private repo; without it, git stops with an
// "unauthorized" message (in the release workflow the COURSE_CONTENT_TOKEN secret provides it).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/BYU-CS-Course-Ops/CS110-course-content.git";
const CLONE = "course-content"; // the clone's folder name; it is also the first part of every path in the indexes
const here = dirname(fileURLToPath(import.meta.url));
const posix = (path) => path.split(sep).join("/");
const isFile = (path) => existsSync(path) && statSync(path).isFile();

// Students don't submit labs (lab1a, old-lab2a-if-else, ...), so they are never needed.
export const isLab = (folderName) => /^(old-)?lab/i.test(folderName);

const SPARSE_PATTERNS = [
  "/canvas/**/assignment/*.py", // starter code
  "/canvas/**/instructions.md", // instructions
  "/canvas/**/test_files/*.txt", // test output: dialog files...
  "/canvas/**/test_files/*.expected*", // ...and expected output files
  "/canvas/**/solutions/test*.py", // (read to find which files the tests pass to dialog(...); never copied)
  "/canvas/**/solution/test*.py",
  "!/canvas/old-content/",
  "!/canvas/**/lab*/**",
  "!/canvas/**/old-lab*/**",
  "!/canvas/**/old-solutions/**",
];

// ---- starter code ----

/** The starter files of every assignment under canvas/: [{ id, name, files: [{ name, src }] }], src relative to `root`. */
export function findStarterCode(canvas, root) {
  const folders = [];
  function walk(current) {
    for (const name of readdirSync(current).sort()) {
      if (name === "old-content" || name.startsWith(".")) continue;
      const path = join(current, name);
      if (!statSync(path).isDirectory()) continue;
      if (name === "assignment") {
        // The autograder image does `ADD assignment/*.py`: direct children only.
        const files = readdirSync(path)
          .filter((f) => f.endsWith(".py") && statSync(join(path, f)).isFile())
          .sort();
        if (files.length) {
          const assignment = dirname(path);
          if (isLab(basename(assignment))) continue;
          folders.push({
            id: posix(relative(canvas, assignment)),
            name: basename(assignment),
            files: files.map((f) => ({ name: f, src: posix(relative(root, join(path, f))) })),
          });
        }
      } else {
        walk(path);
      }
    }
  }
  walk(canvas);
  return folders;
}

// ---- instructions ----

/**
 * assignment id -> instructions.md path relative to `root`. An assignment's instructions are <id>/instructions.md or, when
 * there is none (the progress checks keep theirs there), <id>/solution/instructions.md. Only those two exact paths are
 * ever read: solution/ is never listed or walked into, so nothing else in it (such as solution code) is touched.
 */
export function findInstructions(canvas, root) {
  const assignments = {};
  function walk(current) {
    for (const name of readdirSync(current).sort()) {
      if (name === "old-content" || name === "solution" || name.startsWith(".")) continue;
      const path = join(current, name);
      if (!statSync(path).isDirectory()) continue;
      if (isLab(name)) continue;
      const own = join(path, "instructions.md");
      const inSolution = join(path, "solution", "instructions.md");
      const file = isFile(own) ? own : isFile(inSolution) ? inSolution : null;
      if (file) assignments[posix(relative(canvas, path))] = posix(relative(root, file));
      walk(path);
    }
  }
  walk(canvas);
  return assignments;
}

// ---- test output ----
// From each assignment's test_files/ folder (in solutions/, solution/ or assignment/):
//   dialog files   the expected conversation of a program, with the autograder's markup in it (<<inputs>> and
//                  ``grouped text;name;weight``). That's every *.dialog.txt, plus any other file the assignment's
//                  tests pass to dialog(...) (project4's one_guess_win.txt, ...). The extension removes the markup
//                  the same way the autograder does, which leaves exactly the text Gradescope shows as "expected".
//   *.expected*    expected output files, shown as-is.
// Input data (word lists, books, csv files, ...) is not used, even though it sits in the same folder.

// An assignment's test_files sit in one of these folders, which sit directly in the assignment folder.
const TEST_FILE_PARENTS = new Set(["solutions", "solution", "assignment"]);

// The files an assignment's tests pass to dialog(...): `dialog(test_files / "out_of_stock.dialog.txt", ...)`.
function dialogFilesUsedBy(testsDir) {
  const names = new Set();
  for (const f of readdirSync(testsDir)) {
    if (!/^test.*\.py$/.test(f)) continue;
    const text = readFileSync(join(testsDir, f), "utf8");
    for (const m of text.matchAll(/\bdialog\(\s*test_files\s*\/\s*(['"])([^'"]+)\1/g)) names.add(m[2]);
  }
  return names;
}

/** assignment id -> [{ name, src, kind: "dialog" | "expected" }], src relative to `root`. */
export function findTestOutput(canvas, root) {
  const assignments = {};
  function walk(current, assignmentDir) {
    for (const name of readdirSync(current).sort()) {
      if (name === "old-content" || name === "old-solutions" || name.startsWith(".")) continue;
      const path = join(current, name);
      if (!statSync(path).isDirectory()) continue;
      if (isLab(name)) continue;
      if (name === "test_files" && assignmentDir) {
        const dialogs = dialogFilesUsedBy(current);
        const kindOf = (f) => (f.endsWith(".dialog.txt") || dialogs.has(f) ? "dialog" : f.includes(".expected") ? "expected" : null);
        const files = readdirSync(path)
          .filter((f) => kindOf(f) && statSync(join(path, f)).isFile())
          .sort()
          .map((f) => ({ name: f, src: posix(relative(root, join(path, f))), kind: kindOf(f) }));
        if (files.length) (assignments[posix(relative(canvas, assignmentDir))] ??= []).push(...files);
      } else {
        // A solutions/, solution/ or assignment/ folder belongs to the folder it is in.
        walk(path, TEST_FILE_PARENTS.has(name) ? current : assignmentDir);
      }
    }
  }
  walk(canvas, null);
  return assignments;
}

// ---- fetching ----

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/** Clone, work out the three indexes, copy what they list into `out`, and delete the clone. Returns the names of the indexes made. */
export function fetchCourseContent(out) {
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(tmpdir(), "webrecan-course-"));
  process.on("exit", () => rmSync(stage, { recursive: true, force: true }));
  const dir = join(stage, CLONE);
  const git = (...args) => execFileSync("git", args, { stdio: "inherit" });
  try {
    // Without line-ending conversion, so files are byte-identical on every OS.
    git("-c", "core.autocrlf=false", "clone", "--filter=blob:none", "--no-checkout", "--depth", "1", REPO, dir);
    git("-C", dir, "sparse-checkout", "set", "--no-cone", ...SPARSE_PATTERNS);
    git("-C", dir, "checkout");
  } catch {
    fail(
      "Could not download the CS110 course content.\n" +
        "This needs access to the private repo BYU-CS-Course-Ops/CS110-course-content.\n" +
        "If git asked you to sign in, use a GitHub account that is in the BYU-CS-Course-Ops organization;\n" +
        "an 'unauthorized' or 'repository not found' error means the account has no access.\n" +
        "(In the release workflow, check that the COURSE_CONTENT_TOKEN secret can read that repo.)",
    );
  }
  const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"]).toString().trim();
  const canvas = join(dir, "canvas");

  // Paths in the indexes are relative to the temporary folder, so they read "course-content/canvas/...", the same place
  // the files get in the output.
  const folders = findStarterCode(canvas, stage);
  const instructions = findInstructions(canvas, stage);
  const testOutput = findTestOutput(canvas, stage);
  const indexes = {
    "starter-code.json": { index: { commit, folders }, sources: folders.flatMap((f) => f.files.map((file) => file.src)) },
    "instructions.json": { index: { commit, assignments: instructions }, sources: Object.values(instructions) },
    "test-output.json": { index: { commit, assignments: testOutput }, sources: Object.values(testOutput).flatMap((files) => files.map((file) => file.src)) },
  };
  for (const [name, { index, sources }] of Object.entries(indexes)) {
    for (const src of sources) {
      const to = join(out, src);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(stage, src), to);
    }
    writeFileSync(join(out, name), JSON.stringify(index, null, 1));
  }
  console.log(
    `course content ${commit}: ${folders.length} assignments with ${folders.reduce((n, f) => n + f.files.length, 0)} starter files, ` +
      `${Object.keys(instructions).length} instructions, ${Object.keys(testOutput).length} assignments with ${Object.values(testOutput).reduce((n, files) => n + files.length, 0)} test output files`,
  );
  return Object.keys(indexes).map((name) => name.replace(".json", ""));
}

// Run directly (not imported by a test or package-release.mjs).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--into");
  fetchCourseContent(resolve(at > 0 ? process.argv[at + 1] : join(here, "..", "dist", "WebRecan")));
}
