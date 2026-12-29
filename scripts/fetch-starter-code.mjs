// Fetches the CS110 starter code so the extension can check each recording against the assignment's starter
// files (the same check the autograder does). A step of package-release.mjs: it clones the private
// BYU-CS-Course-Ops/CS110-course-content repo into a temporary folder (see course-content.mjs), copies only the
// starter .py files and starter-code.json into the output folder (default dist/WebRecan/), and deletes the clone.
//
//   node scripts/fetch-starter-code.mjs [--into <folder>]
//
// Labs are skipped: students don't submit them, so they never have recordings to check.
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { cloneCourseContent, outputDir, writeIndex } from "./course-content.mjs";

const posix = (path) => path.split(sep).join("/");

// Students don't submit labs (lab1a, old-lab2a-if-else, ...), so they are never needed.
const isLab = (folderName) => /^(old-)?lab/i.test(folderName);
const SPARSE_PATTERNS = [
  "/canvas/**/assignment/*.py",
  "!/canvas/old-content/",
  "!/canvas/**/lab*/**",
  "!/canvas/**/old-lab*/**",
];

const out = outputDir();
const { stage: root, dir, commit } = cloneCourseContent("starter-code-source", SPARSE_PATTERNS, "starter code");

// ---- build starter-code.json ----

const canvas = join(dir, "canvas");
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

writeIndex({ stage: root, out, indexName: "starter-code.json", index: { commit, folders }, sources: folders.flatMap((f) => f.files.map((file) => file.src)) });
const fileCount = folders.reduce((n, f) => n + f.files.length, 0);
console.log(`starter-code.json: ${folders.length} assignments, ${fileCount} starter files (course content ${commit})`);
