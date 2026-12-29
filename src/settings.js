// The extension's settings and the rules that depend on them. This is a plain script (not a module) because it is
// loaded two ways: as a content script next to content.js (which can't import modules), and by the toolbar popup
// (popup.html). Everything here is a global; nothing touches the page or the browser's storage.

const WEBRECAN_DEFAULTS = {
  hideTestFiles: true, // names starting with "test"
  hideInputOutputFiles: true, // "input" or "output" anywhere in the name
  hideInstructionsRecording: true, // instructions.recording.jsonl.gz
  hideRepeatedRecordings: true, // recordings of recordings: ".recording.jsonl" more than once in the name
  sortOrder: "recordings", // "recordings" (recordings first), "python" (.py files first) or "default" (Gradescope's order)
  autoCollapse: true, // collapse the file Gradescope opens by default
  extensionPicker: true, // on the Add Extension form, WebRecan's own date and time picker for the due and late due date fields (src/extension-times.js)
  aiAdjustment: true, // marking a rubric item that takes off 19, 18, 9 or 8 points ("This code seems like AI") fills the Point Adjustment with minus the autograder's score (src/ai-adjustment.js)
};

const WEBRECAN_SORT_ORDERS = ["recordings", "python", "default"];

/** Is this file hidden (and ignored by the flag and quality checks)? Only the file's own name counts, not its folders. */
function webrecanIgnored(settings, path) {
  const name = String(path).split("/").pop().toLowerCase();
  if (settings.hideTestFiles && name.startsWith("test")) return true;
  if (settings.hideInstructionsRecording && name === "instructions.recording.jsonl.gz") return true;
  if (settings.hideRepeatedRecordings && name.split(".recording.jsonl").length > 2) return true; // x.recording.jsonl.recording.jsonl.gz
  return !!settings.hideInputOutputFiles && (name.includes("input") || name.includes("output"));
}

/** 0 for the files that go on top in this order, 1 for the rest. */
function webrecanFileRank(order, name) {
  if (order === "recordings") return /\.gz(\?|$)/i.test(name) ? 0 : 1;
  if (order === "python") return /\.py$/i.test(name) ? 0 : 1;
  return 0;
}

/** Sort comparator for file names: the top group first, then alphabetical (numbers compared as numbers). */
function webrecanCompareFiles(order, a, b) {
  return webrecanFileRank(order, a) - webrecanFileRank(order, b) || a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** Stored settings with anything missing or of the wrong kind replaced by its default. */
function webrecanNormalize(stored) {
  const out = { ...WEBRECAN_DEFAULTS };
  for (const key of Object.keys(WEBRECAN_DEFAULTS)) {
    if (typeof stored?.[key] === typeof WEBRECAN_DEFAULTS[key]) out[key] = stored[key];
  }
  if (!WEBRECAN_SORT_ORDERS.includes(out.sortOrder)) out.sortOrder = WEBRECAN_DEFAULTS.sortOrder;
  return out;
}

// ---- the Add Extension form (see extension-times.js) ----

const webrecanPad2 = (n) => String(n).padStart(2, "0");

/** Is this one of the form's due or late due date fields (not the release date)? */
function webrecanIsDeadlineField(name) {
  return /\[(dueDate|hardDueDate)\]\[value\]$/.test(String(name || ""));
}

/** "2026-11-13T11:46" -> { year, month (1-12), day, hour12 (1-12), minute, pm }; null if it isn't a date and time. */
function webrecanParseDateTime(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(String(value || ""));
  if (!m) return null;
  const hour24 = Number(m[4]);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour12: hour24 % 12 || 12, minute: Number(m[5]), pm: hour24 >= 12 };
}

/** The reverse: a datetime-local field's value, "2026-11-13T23:59". */
function webrecanFormatDateTime({ year, month, day, hour12, minute, pm }) {
  const hour24 = (hour12 % 12) + (pm ? 12 : 0);
  return `${year}-${webrecanPad2(month)}-${webrecanPad2(day)}T${webrecanPad2(hour24)}:${webrecanPad2(minute)}`;
}

/** Today at 11:59 PM, in the browser's time zone, as a datetime-local field writes it. */
function webrecanTodayEndOfDay(now = new Date()) {
  return webrecanFormatDateTime({ year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(), hour12: 11, minute: 59, pm: true });
}

/** Is this the form's own starting value (about the time it was opened), as opposed to something chosen? */
function webrecanIsAboutNow(value, now = new Date(), toleranceMinutes = 5) {
  if (!webrecanParseDateTime(value)) return false;
  const when = new Date(value); // no zone in the string: read as the browser's own time
  return Number.isFinite(when.getTime()) && Math.abs(when.getTime() - now.getTime()) <= toleranceMinutes * 60 * 1000;
}

/** The 6 weeks (42 days, Sunday first) a calendar shows for a month (1-12): { year, month, day, inMonth }. */
function webrecanMonthGrid(year, month) {
  const start = new Date(year, month - 1, 1 - new Date(year, month - 1, 1).getDay());
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), inMonth: d.getMonth() === month - 1 };
  });
}

// ---- the AI rubric item (see ai-adjustment.js) ----

// The rubric items that mean "this code seems like AI", told apart by the points they take off (the item's number
// depends on the rubric's order, and its wording can change).
const WEBRECAN_AI_ITEM_POINTS = [-19, -18, -9, -8]; // -9 and -8 are the same two items on assignments with a smaller scale

/** Is this the points button's text ("-19.0", or with Gradescope's "−" sign) of one of those rubric items? */
function webrecanIsAiItemPoints(pointsText) {
  const points = Number.parseFloat(String(pointsText ?? "").replace(/[\u2212\u2013\u2014]/g, "-").replace(/,/g, "").trim());
  return Number.isFinite(points) && WEBRECAN_AI_ITEM_POINTS.includes(points);
}

/** The Point Adjustment for an autograder score: minus the score ("100.0" -> "-100"); null if there is nothing to take off. */
function webrecanAdjustmentFor(scoreText) {
  const score = Number.parseFloat(String(scoreText ?? "").replace(/,/g, ""));
  if (!Number.isFinite(score) || score <= 0) return null;
  return String(-Math.round(score * 1000) / 1000);
}

/**
 * Where the autograder's grade page may be, best guess first, from the grade page we are on (/courses/C/questions/Q/
 * submissions/S/grade): links on the page to other questions' grade pages of this submission's course, then the
 * question and submission one before this one (how they've been numbered so far). Each is verified before it's used.
 */
function webrecanAutograderCandidates(pathname, hrefs = []) {
  const here = /^\/courses\/(\d+)\/questions\/(\d+)\/submissions\/(\d+)\/grade\/?$/.exec(pathname);
  if (!here) return [];
  const [, course, question, submission] = here;
  const out = [];
  const add = (path) => {
    if (path !== pathname && !out.includes(path)) out.push(path);
  };
  const guess = `/courses/${course}/questions/${Number(question) - 1}/submissions/${Number(submission) - 1}/grade`;
  for (const href of hrefs) {
    let path;
    try {
      path = new URL(href, "https://www.gradescope.com").pathname;
    } catch {
      continue;
    }
    const m = /^\/courses\/(\d+)\/questions\/(\d+)\/submissions\/(\d+)\/grade\/?$/.exec(path);
    // Another question's page for the same student: its submission id is near ours (no next/previous student links)
    if (m && m[1] === course && m[2] !== question && Math.abs(Number(m[3]) - Number(submission)) <= 3) add(path.replace(/\/$/, ""));
  }
  add(guess);
  return out;
}

// ---- the note for the sheet (see ai-adjustment.js and the Apps Script web app in the sheet) ----

/** Only these rubric items (-19, or -9 on a smaller scale; not the -18 and -8 ones) also ask for a note to put in the sheet. */
const WEBRECAN_NOTE_ITEM_POINTS = [-19, -9];

/** Is this the points button's text of the item that asks for a note? */
function webrecanIsNoteItemPoints(pointsText) {
  const points = Number.parseFloat(String(pointsText ?? "").replace(/[\u2212\u2013\u2014]/g, "-").replace(/,/g, "").trim());
  return WEBRECAN_NOTE_ITEM_POINTS.includes(points);
}

/** "Jack   Johnson" -> "Jack J" (first name and the last name's initial); one name stays as it is; "" if there is none. */
function webrecanTaShortName(fullName) {
  const words = String(fullName ?? "").split(/\s+/).filter(Boolean);
  if (words.length < 2) return words[0] ?? "";
  return `${words[0]} ${[...words[words.length - 1]][0]}`;
}

/**
 * The assignment's name for the sheet: the part of its title before a colon or a spaced dash ("Homework 4c: Program
 * Arguments | Gradescope" and "Homework 5c - Counting" both give "Homework 4c" / "Homework 5c").
 */
function webrecanAssignmentName(title) {
  const first = String(title ?? "").split(" | ")[0];
  return first.split(/:|\s[-\u2013\u2014]\s/)[0].replace(/\s+/g, " ").trim();
}

/** Today as the sheet writes it: month/day, no zeros ("12/2"). */
function webrecanNoteDate(now = new Date()) {
  return `${now.getMonth() + 1}/${now.getDate()}`;
}

/** The section numbers in the roster's section texts ("C S 110-003: How to Program" gives "003"); several are joined with ", ". "" if none. */
function webrecanSectionNumbers(texts) {
  const found = [];
  for (const text of texts) {
    const number = /-\s*(\d+)\s*:/.exec(String(text ?? ""))?.[1];
    if (number && !found.includes(number)) found.push(number);
  }
  return found.join(", ");
}

/** The student as the sheet names them: "Jack Johnson (003)" (just the name if the section isn't known). */
function webrecanStudentLabel(name, section) {
  return section ? `${name} (${section})` : name;
}

/**
 * The note as the sheet will show it: "Assignment: …", "Note: …", "TA: …", "Date: (12/2)" and, when the submission's address is
 * known, "View submission" (the sheet bolds the labels and makes the words after "Link:" a hyperlink to that address,
 * which is sent alongside; see apps-script/AiNotes.gs).
 */
function webrecanNoteEntry({ assignment, note, ta, date, url }) {
  return `Assignment: ${assignment}\n\nNote: ${note}\n\nTA: ${ta}\nDate: (${date})${url ? "\nView submission" : ""}`;
}
