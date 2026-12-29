// Fetches each CS110 assignment's expected test output so the extension can pass it to recan as --approved-pastes:
// the Gradescope test results show students the expected output, so a student who copies a line from it (an error
// message, a prompt) isn't pasting something unapproved. A step of package-release.mjs: it clones the private
// BYU-CS-Course-Ops/CS110-course-content repo into a temporary folder (see course-content.mjs), copies only the files
// listed below and test-output.json into the output folder (default dist/WebRecan/), and deletes the clone.
//
//   node scripts/fetch-test-output.mjs [--into <folder>]
//
// The extension picks an assignment from its starter files, and the test output is looked up for that assignment, so
// the starter code goes into the same package. Labs are skipped (students don't submit them). The id is the assignment
// folder relative to canvas/, the same id starter-code.json uses.
//
// What it fetches, from each assignment's test_files/ folder (solutions/, solution/ or assignment/):
//   dialog files   the expected conversation of a program, with the autograder's markup in it (<<inputs>> and
//                  ``grouped text;name;weight``). That's every *.dialog.txt, plus any other file the assignment's
//                  tests pass to dialog(...) (project4's one_guess_win.txt, ...). The extension removes the markup
//                  the same way the autograder does, which leaves exactly the text Gradescope shows as "expected".
//   *.expected*    expected output files, shown as-is.
// Input data (word lists, books, csv files, ...) is not used, even though it sits in the same folder.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { cloneCourseContent, outputDir, writeIndex } from "./course-content.mjs";

const posix = (path) => path.split(sep).join("/");

// Students don't submit labs (lab1a, old-lab2a-if-else, ...), so they are never needed.
const isLab = (folderName) => /^(old-)?lab/i.test(folderName);
const SPARSE_PATTERNS = [
  "/canvas/**/test_files/*.txt",
  "/canvas/**/test_files/*.expected*",
  "/canvas/**/solutions/test*.py",
  "/canvas/**/solution/test*.py",
  "!/canvas/old-content/",
  "!/canvas/**/lab*/**",
  "!/canvas/**/old-lab*/**",
  "!/canvas/**/old-solutions/**",
];
// An assignment's test_files sit in one of these folders, which sit directly in the assignment folder.
const TEST_FILE_PARENTS = new Set(["solutions", "solution", "assignment"]);

const out = outputDir();
const { stage: root, dir, commit } = cloneCourseContent("test-output-source", SPARSE_PATTERNS, "test output");

// ---- build test-output.json ----

const canvas = join(dir, "canvas");
const assignments = {};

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

writeIndex({ stage: root, out, indexName: "test-output.json", index: { commit, assignments }, sources: Object.values(assignments).flatMap((files) => files.map((file) => file.src)) });
const fileCount = Object.values(assignments).reduce((n, files) => n + files.length, 0);
console.log(`test-output.json: ${Object.keys(assignments).length} assignments, ${fileCount} files (course content ${commit})`);
