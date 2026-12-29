// Fetches each CS110 assignment's instructions.md so the extension can pass it to recan as --approved-pastes:
// pasting the sample output (or code) given in the instructions is then an approved paste, not an unapproved one.
// The autograder does the same. A step of package-release.mjs: it clones the private
// BYU-CS-Course-Ops/CS110-course-content repo into a temporary folder (see course-content.mjs), copies only the
// instructions.md files and instructions.json into the output folder (default dist/WebRecan/), and deletes the clone.
//
//   node scripts/fetch-instructions.mjs [--into <folder>]
//
// The extension picks an assignment from its starter files, and the instructions are looked up for that assignment, so
// the starter code goes into the same package. Labs are skipped (students don't submit them). A progress check keeps
// its instructions in solution/instructions.md; that one file is used (see instructions-index.mjs). The assignment id
// is the assignment folder relative to canvas/, the same id starter-code.json uses.
import { join } from "node:path";
import { cloneCourseContent, outputDir, writeIndex } from "./course-content.mjs";
import { findInstructions } from "./instructions-index.mjs";


const SPARSE_PATTERNS = [
  "/canvas/**/instructions.md",
  "!/canvas/old-content/",
  "!/canvas/**/lab*/**",
  "!/canvas/**/old-lab*/**",
];

const out = outputDir();
const { stage: root, dir, commit } = cloneCourseContent("instructions-source", SPARSE_PATTERNS, "instructions");

// ---- build instructions.json ----

const assignments = findInstructions(join(dir, "canvas"), root);

writeIndex({ stage: root, out, indexName: "instructions.json", index: { commit, assignments }, sources: Object.values(assignments) });
console.log(`instructions.json: ${Object.keys(assignments).length} instructions (course content ${commit})`);
