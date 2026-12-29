// On a grade page, marking the "This code seems like AI" rubric item (found by the points it takes off: -19, -18, -9 or -8, see
// settings.js) fills the Point Adjustment box with minus the
// autograder's score (a student who has 100/100 on the autograder gets -100), and unmarking it clears what was filled.
// The -19 and -9 items also ask for a note for the sheet (below). The switch for this is in the toolbar popup (settings.js).
//
// The autograder is another question of the same assignment, so its grade page is loaded in a hidden frame (the score
// is drawn by Gradescope's own scripts, so fetching the page's HTML wouldn't have it) and the total is read from there.
// Where that page is: a link on this page, or the question and submission numbers one before this page's. Whichever page
// it is, it only counts as the autograder's if it says "Autograder Results" and shows a total.
//
// Only a change the grader just made counts (a click or key press a moment ago), not Gradescope redrawing the page
// when you move to another student. A box that already holds something else is never overwritten.
// Wrapped in a function: content scripts share one global scope.
(() => {
  const LOCK_AFTER_NOTE = false; // true: saving a note also locks the assignment for the student (turned off for now)
  const GRADE_PAGE = /^\/courses\/\d+\/questions\/\d+\/submissions\/\d+\/grade\/?$/;
  const area = chrome.storage.sync ?? chrome.storage.local;
  let enabled = WEBRECAN_DEFAULTS.aiAdjustment;
  let lastInput = 0; // when the grader last clicked or pressed a key
  const filled = new Map(); // grade page path -> the value we put in the box there
  const scores = new Map(); // grade page path -> Promise of the autograder's score text ("100.0"), or null

  const setValue = (input, value) => {
    // Focusing the box (so Gradescope saves it when it is left) must not scroll the page down to it: whatever was scrolled
    // is put back afterwards.
    const scrolled = [];
    for (let node = input.parentElement; node; node = node.parentElement) scrolled.push([node, node.scrollTop, node.scrollLeft]);
    const [x, y] = [window.scrollX, window.scrollY];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.focus({ preventScroll: true });
    input.blur();
    for (const [node, top, left] of scrolled) {
      if (node.scrollTop !== top) node.scrollTop = top;
      if (node.scrollLeft !== left) node.scrollLeft = left;
    }
    if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
  };

  /** A box's text as a number: Gradescope writes minus as "−" (not "-") and may add a decimal ("-100.0"). NaN if it isn't one. */
  const numberOf = (text) => Number.parseFloat(String(text ?? "").replace(/[\u2212\u2013\u2014]/g, "-").replace(/,/g, "").trim());

  /** Is the box still holding what we put there? Compared as numbers, so "-100", "-100.0" and "−100" are all the same. */
  const holdsOurs = (box, ours) => {
    if (ours === undefined) return false;
    if (box.value === ours) return true;
    const [a, b] = [numberOf(box.value), numberOf(ours)];
    return Number.isFinite(a) && a === b;
  };

  /** The text of the autograder's total ("100.0") in a document, or null if it isn't the autograder's page or has no total yet. */
  function autograderScore(doc) {
    if (!/autograder results/i.test(doc.body?.textContent || "")) return null;
    const text = doc.querySelector(".totalPoints--numerator")?.textContent?.trim();
    return text || null;
  }

  /** Load a page in a hidden frame and wait until `read(its document)` gives something (the page draws itself a moment after loading). null if it never does. */
  function inFrame(path, read, timeoutMs) {
    return new Promise((resolve) => {
      const frame = document.createElement("iframe");
      frame.className = "webrecan-aiframe";
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0;visibility:hidden;";
      let timer;
      let poll;
      const finish = (value) => {
        clearTimeout(timer);
        clearInterval(poll);
        frame.remove();
        resolve(value);
      };
      timer = setTimeout(() => finish(null), timeoutMs);
      frame.addEventListener("load", () => {
        clearInterval(poll);
        const check = () => {
          try {
            const value = read(frame.contentDocument);
            if (value) finish(value);
          } catch {
            finish(null); // not readable (not our page after all)
          }
        };
        poll = setInterval(check, 250);
        check();
      });
      frame.src = path;
      document.body.append(frame);
    });
  }

  /** Load a grade page in a hidden frame and wait for its autograder total. null if it never shows one. */
  const scoreFrom = (path) => inFrame(path, autograderScore, 12000);

  const SECTION_SPAN = ".sectionsColumnCell--sectionSpan";
  const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();

  /** The section number(s) of the student's row on the roster ("003"), or null while it isn't there. */
  function sectionOf(doc, student) {
    const name = squash(student);
    if (!name) return null;
    for (const span of doc.querySelectorAll(SECTION_SPAN)) {
      let row = span.closest?.("tr, [role='row']") ?? null;
      for (let up = span.parentElement, i = 0; !row && up && i < 8; up = up.parentElement, i++) if (squash(up.textContent).includes(name)) row = up;
      if (!row || !squash(row.textContent).includes(name)) continue;
      const section = webrecanSectionNumbers([...row.querySelectorAll(SECTION_SPAN)].map((node) => node.textContent));
      if (section) return section;
    }
    return null;
  }

  const sections = new Map(); // course id + student -> Promise of their section ("003"), or null

  /** The student's section, read from the course roster (the Memberships page) in a hidden frame; looked for once per student. */
  function findSection(student) {
    const course = /^\/courses\/(\d+)\//.exec(location.pathname)?.[1];
    const key = `${course}:${squash(student)}`;
    if (!course || !squash(student)) return Promise.resolve(null);
    if (!sections.has(key)) {
      const found = inFrame(`/courses/${course}/memberships`, (doc) => sectionOf(doc, student), 20000);
      sections.set(key, found);
      found.then((section) => section || sections.delete(key)); // a miss may be only a slow page: try again next time
    }
    return sections.get(key);
  }

  /** The autograder's score for the grade page we're on; looked for once per page. */
  function findScore() {
    const here = location.pathname.replace(/\/$/, "");
    if (!scores.has(here)) {
      scores.set(
        here,
        (async () => {
          const hrefs = [...document.querySelectorAll('a[href*="/questions/"]')].map((a) => a.getAttribute("href"));
          for (const path of webrecanAutograderCandidates(here, hrefs)) {
            const score = await scoreFrom(path);
            if (score) return score;
          }
          return null;
        })(),
      );
    }
    return scores.get(here);
  }

  const adjustmentBox = () => document.getElementById("pointAdjustment");
  const pressed = (item) => item.querySelector(".rubricItem--key")?.getAttribute("aria-pressed") === "true";

  async function marked(item) {
    const here = location.pathname.replace(/\/$/, "");
    const box = adjustmentBox();
    if (!box) return;
    if (box.value.trim() !== "" && !holdsOurs(box, filled.get(here))) return; // something else is in there: leave it
    const score = await findScore();
    if (!score) {
      console.warn("[webrecan] couldn't find the autograder's score, so the Point Adjustment wasn't filled in");
      return;
    }
    const value = webrecanAdjustmentFor(score);
    const now = adjustmentBox();
    if (!value || !now || !pressed(item) || location.pathname.replace(/\/$/, "") !== here) return; // changed meanwhile
    if (now.value.trim() !== "" && !holdsOurs(now, filled.get(here))) return;
    filled.set(here, value);
    setValue(now, value);
  }

  /**
   * The item was unmarked: clear the box if it holds what we filled in. After the page was reloaded we no longer know what
   * we filled in, so a box holding minus the autograder's score counts too.
   */
  async function unmarked() {
    const here = location.pathname.replace(/\/$/, "");
    const ours = filled.get(here);
    filled.delete(here);
    const box = adjustmentBox();
    if (!box || box.value.trim() === "") return;
    if (holdsOurs(box, ours)) return setValue(box, "");
    const score = await findScore();
    const value = webrecanAdjustmentFor(score);
    const now = adjustmentBox();
    if (value && now && location.pathname.replace(/\/$/, "") === here && !pressedAnyAi() && holdsOurs(now, value)) return setValue(now, "");
    if (ours !== undefined) console.info(`[webrecan] left the Point Adjustment alone: it holds "${box.value}", not the "${ours}" that was filled in`);
  }

  /** Is any of the AI items marked right now? (Unmarking one while another is still marked leaves the adjustment as it is.) */
  const pressedAnyAi = () =>
    [...document.querySelectorAll(".rubricItem")].some((item) => webrecanIsAiItemPoints(item.querySelector(".rubricField-points")?.textContent) && pressed(item));

  // ---- the note for the sheet ----
  // Marking the -19 (or -9) item also asks why the code seemed like AI and adds the answer, with the assignment, the TA and the
  // date, to the sheet (the Apps Script web app in the sheet). The background script sends it, to the address set at the
  // top of src/background.js. Unmarking the item leaves the sheet as it is.

  const h = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  /** What the sheet's note is made of, from the page: the student, the assignment (before a colon or dash), the TA, and today's date. */
  function noteFields() {
    const pageNow = typeof page !== "undefined" ? page : null; // content.js's reading of the page (so it follows Next student)
    return {
      student: String(pageNow?.owner?.name ?? "").replace(/\s+/g, " ").trim(),
      assignment: webrecanAssignmentName(pageNow?.assignmentTitle),
      ta: webrecanTaShortName(document.querySelector(".sidebar-hello-name")?.textContent),
      date: webrecanNoteDate(),
      url: location.origin ? location.origin + location.pathname : "", // this submission's grade page (no query or #)
    };
  }

  let toastTimer;
  function toast(message, isError = false) {
    document.querySelector(".webrecan-notetoast")?.remove();
    const node = h("div", `webrecan-notetoast${isError ? " error" : ""}`, message);
    node.setAttribute("role", "status");
    document.body.append(node);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.remove(), isError ? 8000 : 4000);
  }

  let asking = false; // one prompt at a time

  async function askNote() {
    if (asking) return;
    let configured = false;
    try {
      configured = !!(await chrome.runtime.sendMessage({ type: "ai-note-status" }))?.configured;
    } catch {
      // treated as not set up
    }
    if (!configured) {
      toast("WebRecan: the sheet for AI notes isn't set up in this version of the extension (its address goes at the top of src/background.js).", true);
      return;
    }
    asking = true;
    const fields = noteFields();
    const missing = [["student", "the student's name"], ["assignment", "the assignment's name"], ["ta", "your name"]].filter(([key]) => !fields[key]).map(([, label]) => label);

    const section = findSection(fields.student); // looked up while the note is typed
    const overlay = h("div", "webrecan-notedialog"); // not "webrecan-dialog": content.js deletes those it didn't make
    const box = h("div", "box");
    const input = h("input", "note");
    input.type = "text";
    input.placeholder = "e.g. Inline Code Completion";
    input.setAttribute("aria-label", "Why does this code seem like AI?");
    input.autocomplete = "off";
    const problem = h("div", "problem");
    const skip = h("button", "skip", "Skip");
    const save = h("button", "save", LOCK_AFTER_NOTE ? "Add to Sheet and Lock Assignment" : "Add to sheet");
    skip.type = save.type = "button";
    const buttons = h("div", "buttons");
    buttons.append(skip, save);
    box.append(h("div", "title", "Why does this code seem like AI?"), input, problem, buttons);
    overlay.append(box);

    const show = () => {
      const note = input.value.replace(/\s+/g, " ").trim();
      save.disabled = !note || missing.length > 0;
    };
    if (missing.length) problem.textContent = `Couldn't read ${missing.join(" and ")} from this page, so this can't be saved.`;
    show();
    input.addEventListener("input", show);

    const done = () => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      asking = false;
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        done();
      }
    };
    document.addEventListener("keydown", onKey, true);
    // Typing here must not reach Gradescope's own keyboard shortcuts (the number keys mark rubric items)
    for (const type of ["keydown", "keyup", "keypress"]) overlay.addEventListener(type, (event) => event.stopPropagation());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !save.disabled) save.click();
    });
    skip.addEventListener("click", done);
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) done();
    });
    save.addEventListener("click", async () => {
      save.disabled = skip.disabled = input.disabled = true;
      save.textContent = "Saving…";
      problem.textContent = "";
      try {
        // The sheet gets the finished line and the student's name; everything is already tidied here, and the note is required
        const note = input.value.replace(/\s+/g, " ").trim();
        if (!note) throw new Error("write a note first");
        const found = await section;
        const res = await chrome.runtime.sendMessage({ type: "ai-note", student: webrecanStudentLabel(fields.student, found), entry: webrecanNoteEntry({ ...fields, note }), url: fields.url });
        if (!res?.ok) throw new Error(res?.error || "no response from the extension");
        const saved = (res.duplicate ? "That note is already in the sheet" : "Added to the sheet") + (found ? "" : " (without a section: it wasn't on the roster)");
        let lock = null;
        if (LOCK_AFTER_NOTE) {
          save.textContent = "Locking…";
          // The note is in the sheet; now lock the assignment for this student (without the Lock Assignment button's question)
          lock = typeof lockResubmission === "function" ? await lockResubmission({ confirmFirst: false }) : { ok: false, error: "locking isn't available here" };
        }
        done();
        if (!lock) toast(`${saved}.`);
        else if (lock.ok) toast(`${saved} and the assignment is locked.`);
        else toast(`${saved}, but the assignment wasn't locked: ${lock.error}`, true);
      } catch (e) {
        problem.textContent = `Couldn't save: ${e.message}`;
        save.textContent = "Try again";
        skip.disabled = input.disabled = false;
        show();
      }
    });
    document.body.append(overlay);
    input.focus();
  }

  function changed(item) {
    if (!enabled || !GRADE_PAGE.test(location.pathname) || Date.now() - lastInput > 1500) return;
    const points = item.querySelector(".rubricField-points")?.textContent;
    if (!webrecanIsAiItemPoints(points)) return;
    if (pressed(item)) {
      marked(item);
      if (webrecanIsNoteItemPoints(points)) askNote();
    } else unmarked();
  }

  for (const type of ["click", "keydown"]) document.addEventListener(type, () => (lastInput = Date.now()), true);
  new MutationObserver((records) => {
    for (const record of records) {
      const item = record.target.closest?.(".rubricItem");
      if (item && record.target.classList.contains("rubricItem--key")) changed(item);
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["aria-pressed"], subtree: true });

  async function load() {
    try {
      enabled = webrecanNormalize(await area.get(WEBRECAN_DEFAULTS)).aiAdjustment;
    } catch (e) {
      console.warn("[webrecan] couldn't read the settings; using the defaults", e);
    }
  }
  load();
  chrome.storage.onChanged.addListener(load);
})();
