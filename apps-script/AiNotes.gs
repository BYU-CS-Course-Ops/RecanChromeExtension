// NOT DEPLOYED FROM HERE. This file is only a copy kept in the repo. To change what the sheet does, paste it into the
// sheet's Apps Script project (the sheet's Extensions > Apps Script), save, then redeploy from the Apps Script dashboard:
// Deploy > Manage deployments > pencil icon > Version: New version > Deploy. (Saving alone doesn't change the live web app.)
// The web app's address (the /exec URL) is AI_NOTES_URL at the top of src/background.js.
//
// WebRecan: notes on code that seemed like AI, kept in three worksheets (all written on every save):
//   "AI Notes"                  one column per student: row 1 the name, then each note as labeled lines (labels bold)
//   "Alt AI Notes"              one row per student: Student | Assignment (each one listed) | Notes ("<Assignment> - <Note> - <TA> (<Date>)")
//   "Alt AI Notes (Transposed)" the same as "Alt AI Notes" turned on its side: one column per student
// The extension sends the student's name (with their section, like "Jack Johnson (003)") and the finished entry
// ("Assignment: …", "Note: …", "TA: …", "Date: (…)", and a last line "View submission" that becomes a hyperlink to the
// request's `url`, the submission's address); this only files it.

const AI_NOTES_SHEET = "AI Notes";
const AI_NOTES_ALT_SHEET = "Alt AI Notes";
const AI_NOTES_TRANSPOSED_SHEET = "Alt AI Notes (Transposed)";
const AI_NOTES_ALT_HEADER = ["Student", "Assignment", "Notes"];
const AI_NOTES_FIRST_ROW = 2; // row 1 of "AI Notes" is the names
const AI_NOTES_MIN_WIDTH = 120; // a column is never narrower than this (pixels)
const AI_NOTES_MAX_WIDTH = 600; // ...or wider than this (the text wraps instead)
const AI_NOTES_CHAR_WIDTH = 7; // pixels per character
const AI_NOTES_PADDING = 16;

/** The web app's entry point. If this project already has a doPost, delete this one and add the "ai-note" line to yours. */
function doPost(e) {
  const body = JSON.parse((e.postData && e.postData.contents) || "{}");
  if (body.action === "ai-note") return aiNotesPost(body);
  return aiNotesJson({ ok: false, error: "Unknown action." });
}

/** File the note in a request ({ student, entry, url }, already parsed from JSON) in all three worksheets and answer with JSON. */
function aiNotesPost(request) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000); // two TAs saving at once must not write into the same cell
    if (!request.student || !request.entry) throw new Error("A student and a note are needed.");
    const parts = aiNotesParse(request.entry); // before anything is written, so a bad entry leaves the sheets alone
    const result = aiNotesAdd(aiNotesSheet(AI_NOTES_SHEET), request.student, request.entry, request.url);
    if (result.added) aiNotesAddAlt(request.student, parts);
    SpreadsheetApp.flush(); // apply the writes now, so the open sheet shows them right away
    return aiNotesJson({ ok: true, ...result, entry: request.entry });
  } catch (error) {
    return aiNotesJson({ ok: false, error: String(error && error.message ? error.message : error) });
  } finally {
    lock.releaseLock();
  }
}

// ---- "AI Notes": a column per student ----

/** The 0-based index of the first empty cell in a list of values; the length if there is none. */
function aiNotesFirstEmpty(values) {
  const index = values.findIndex((value) => String(value).trim() === "");
  return index === -1 ? values.length : index;
}

/** Put the entry under the student's name (adding a column for a new student); never the same entry twice. */
function aiNotesAdd(sheet, student, entry, url) {
  const values = sheet.getDataRange().getValues(); // one read: the names row and every note
  const header = values[0] || [];
  let index = header.findIndex((cell) => String(cell).trim().toLowerCase() === student.toLowerCase());
  const isNew = index === -1;
  if (isNew) index = aiNotesFirstEmpty(header); // a new student: the first empty header cell, or the next column over
  const column = index + 1;
  const notes = values.slice(AI_NOTES_FIRST_ROW - 1).map((row) => (row[index] === undefined ? "" : row[index]));
  if (notes.some((note) => String(note).trim() === entry.trim())) return { added: false, duplicate: true, column };
  const row = AI_NOTES_FIRST_ROW + aiNotesFirstEmpty(notes);
  if (isNew) aiNotesWrite(sheet.getRange(1, column), student);
  aiNotesWriteEntry(sheet.getRange(row, column), entry, url);
  aiNotesLayout(sheet, column, student, notes.concat(entry));
  return { added: true, column, row };
}

/** Name bold and centered; notes wrap and sit at the top; the column as wide as the longest of the name and the "Assignment: …" lines. */
function aiNotesLayout(sheet, column, name, notes) {
  sheet.getRange(1, column).setFontWeight("bold").setHorizontalAlignment("center");
  sheet.setColumnWidth(column, aiNotesWidth([String(name)].concat(notes.map((note) => String(note).split("\n")[0]))));
  const cells = sheet.getRange(AI_NOTES_FIRST_ROW, column, Math.max(sheet.getMaxRows() - AI_NOTES_FIRST_ROW + 1, 1), 1);
  cells.setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP).setVerticalAlignment("top");
}

/** Write a note with its labels (Assignment:, Note:, TA:, Date:) in bold and its "View submission" line as a hyperlink to `url`. */
function aiNotesWriteEntry(range, entry, url) {
  range.setNumberFormat("@");
  const bold = SpreadsheetApp.newTextStyle().setBold(true).build();
  const builder = SpreadsheetApp.newRichTextValue().setText(entry);
  const label = /^(Assignment|Note|TA|Date):/gm;
  let match;
  while ((match = label.exec(entry))) builder.setTextStyle(match.index, match.index + match[0].length, bold);
  const link = /^View submission$/m.exec(entry); // the words to turn into the hyperlink
  if (link && /^https:\/\//.test(String(url || ""))) builder.setLinkUrl(link.index, link.index + link[0].length, url);
  range.setRichTextValue(builder.build());
}

// ---- "Alt AI Notes": a row per student ----

/** The four fields of an entry ("Assignment: …", "Note: …", "TA: …", "Date: (…)"). */
function aiNotesParse(entry) {
  const get = (label) => {
    const match = new RegExp("^" + label + ":[ \\t]*(.*)$", "m").exec(entry);
    return match ? match[1].trim() : "";
  };
  const parts = { assignment: get("Assignment"), note: get("Note"), ta: get("TA"), date: get("Date").replace(/^\((.*)\)$/, "$1") };
  if (!parts.assignment || !parts.note) throw new Error("Couldn't read the assignment and note from the entry.");
  return parts;
}

/** Add to the student's row (a new row for a new student): the assignment goes on the end of the Assignment cell, the line on the end of Notes. */
function aiNotesAddAlt(student, parts) {
  const sheet = aiNotesSheet(AI_NOTES_ALT_SHEET);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, AI_NOTES_ALT_HEADER.length).setNumberFormat("@").setValues([AI_NOTES_ALT_HEADER]);
  }
  const values = sheet.getDataRange().getValues();
  let index = values.findIndex((row, i) => i > 0 && String(row[0]).trim().toLowerCase() === student.toLowerCase());
  if (index === -1) index = values.length; // a new student goes under the last row
  const row = index + 1;
  const current = values[index] || [];
  const assignments = String(current[1] === undefined ? "" : current[1]).split("\n").filter((line) => line.trim());
  const notes = String(current[2] === undefined ? "" : current[2]).split("\n").filter((line) => line.trim());
  if (!assignments.includes(parts.assignment)) assignments.push(parts.assignment);
  notes.push(`${parts.assignment} - ${parts.note} - ${parts.ta} (${parts.date})`);
  sheet.getRange(row, 1, 1, 3).setNumberFormat("@").setValues([[student, assignments.join("\n"), notes.join("\n")]]);
  aiNotesLayoutAlt(sheet);
  aiNotesRebuildTransposed(sheet);
}

/** Bold centered header; wrapped, top-aligned cells; each column as wide as its longest line. */
function aiNotesLayoutAlt(sheet) {
  const values = sheet.getDataRange().getValues();
  sheet.getRange(1, 1, 1, AI_NOTES_ALT_HEADER.length).setFontWeight("bold").setHorizontalAlignment("center");
  sheet.getRange(1, 1, values.length, AI_NOTES_ALT_HEADER.length).setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP).setVerticalAlignment("top");
  AI_NOTES_ALT_HEADER.forEach((_, c) => sheet.setColumnWidth(c + 1, aiNotesWidth(aiNotesLines(values.map((row) => row[c])))));
}

// ---- "Alt AI Notes (Transposed)": the row-per-student sheet turned on its side ----

/** Redraw the transposed sheet from the "Alt AI Notes" one (so the two can't disagree). */
function aiNotesRebuildTransposed(source) {
  const values = source.getDataRange().getValues();
  const rows = values[0].length;
  const columns = values.length;
  const turned = values[0].map((_, c) => values.map((row) => row[c]));
  const sheet = aiNotesSheet(AI_NOTES_TRANSPOSED_SHEET);
  sheet.clear();
  if (sheet.getMaxRows() < rows) sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows());
  if (sheet.getMaxColumns() < columns) sheet.insertColumnsAfter(sheet.getMaxColumns(), columns - sheet.getMaxColumns());
  const all = sheet.getRange(1, 1, rows, columns);
  all.setNumberFormat("@").setValues(turned);
  all.setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP).setVerticalAlignment("top");
  sheet.getRange(1, 1, 1, columns).setFontWeight("bold").setHorizontalAlignment("center"); // the students' names
  sheet.getRange(1, 1, rows, 1).setFontWeight("bold"); // the row labels
  for (let c = 0; c < columns; c++) sheet.setColumnWidth(c + 1, aiNotesWidth(aiNotesLines(turned.map((row) => row[c]))));
}

// ---- shared ----

/** Every line of every cell value, as text. */
function aiNotesLines(cells) {
  return cells.reduce((lines, cell) => lines.concat(String(cell === undefined ? "" : cell).split("\n")), []);
}

/** A column wide enough for the longest of the lines (between the minimum and maximum width). */
function aiNotesWidth(lines) {
  const longest = Math.max(0, ...lines.map((line) => String(line).length));
  return Math.min(AI_NOTES_MAX_WIDTH, Math.max(AI_NOTES_MIN_WIDTH, longest * AI_NOTES_CHAR_WIDTH + AI_NOTES_PADDING));
}

/** Run by hand once: formats "AI Notes" as it is, and builds the two Alt sheets from what is already in it. */
function aiNotesFormatAll() {
  const sheet = aiNotesSheet(AI_NOTES_SHEET);
  const values = sheet.getDataRange().getValues();
  (values[0] || []).forEach((name, i) => {
    if (!String(name).trim()) return;
    const notes = values.slice(AI_NOTES_FIRST_ROW - 1).map((row) => (row[i] === undefined ? "" : String(row[i])));
    notes.forEach((entry, r) => {
      if (entry.trim() && !/^View submission$/m.test(entry)) aiNotesWriteEntry(sheet.getRange(AI_NOTES_FIRST_ROW + r, i + 1), entry); // (one with a link was formatted when saved; rewriting it would lose the link)
    });
    aiNotesLayout(sheet, i + 1, name, notes);
    // the Alt sheets: only notes in the labeled layout (older one-line notes can't be split into fields)
    notes.forEach((entry) => {
      try {
        const alt = aiNotesSheet(AI_NOTES_ALT_SHEET);
        const parts = aiNotesParse(entry);
        const lines = alt.getLastRow() > 1 ? alt.getDataRange().getValues().map((row) => String(row[0]).trim().toLowerCase() + "|" + String(row[2])) : [];
        const line = `${parts.assignment} - ${parts.note} - ${parts.ta} (${parts.date})`;
        if (!lines.some((existing) => existing.startsWith(String(name).trim().toLowerCase() + "|") && existing.includes(line))) aiNotesAddAlt(String(name).trim(), parts);
      } catch (error) {
        // not in the labeled layout: skip it
      }
    });
  });
}

/** Write as plain text, so a name starting with "=" or "+" isn't read as a formula. */
function aiNotesWrite(range, text) {
  range.setNumberFormat("@");
  range.setValue(text);
}

/** The worksheet with this name, created if it isn't there. */
function aiNotesSheet(name) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  return spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
}

function aiNotesJson(object) {
  return ContentService.createTextOutput(JSON.stringify(object)).setMimeType(ContentService.MimeType.JSON);
}
