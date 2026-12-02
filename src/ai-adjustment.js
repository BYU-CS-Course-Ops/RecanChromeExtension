// On a grade page, marking the "This code seems like AI" rubric item (found by the points it takes off: -19 or -18, see
// settings.js) fills the Point Adjustment box with minus the
// autograder's score (a student who has 100/100 on the autograder gets -100), and unmarking it clears what was filled.
// The switch for this is in the toolbar popup (settings.js).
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

  /** Is the box still holding what we put there? Compared as numbers: Gradescope may show "-100" as "-100.0" once it's saved. */
  const holdsOurs = (box, ours) => {
    if (ours === undefined) return false;
    if (box.value === ours) return true;
    const [a, b] = [Number.parseFloat(box.value), Number.parseFloat(ours)];
    return Number.isFinite(a) && a === b;
  };

  /** The text of the autograder's total ("100.0") in a document, or null if it isn't the autograder's page or has no total yet. */
  function autograderScore(doc) {
    if (!/autograder results/i.test(doc.body?.textContent || "")) return null;
    const text = doc.querySelector(".totalPoints--numerator")?.textContent?.trim();
    return text || null;
  }

  /** Load a grade page in a hidden frame and wait for its autograder total. null if it never shows one. */
  function scoreFrom(path) {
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
      timer = setTimeout(() => finish(null), 12000);
      frame.addEventListener("load", () => {
        clearInterval(poll);
        const check = () => {
          try {
            const score = autograderScore(frame.contentDocument);
            if (score) finish(score);
          } catch {
            finish(null); // not readable (not our page after all)
          }
        };
        poll = setInterval(check, 250); // the total is drawn by the page's own scripts, a moment after it loads
        check();
      });
      frame.src = path;
      document.body.append(frame);
    });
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

  function unmarked() {
    const here = location.pathname.replace(/\/$/, "");
    const box = adjustmentBox();
    if (box && holdsOurs(box, filled.get(here))) setValue(box, "");
    else if (box && filled.has(here)) console.info(`[webrecan] left the Point Adjustment alone: it holds "${box.value}", not the "${filled.get(here)}" that was filled in`);
    filled.delete(here);
  }

  function changed(item) {
    if (!enabled || !GRADE_PAGE.test(location.pathname) || Date.now() - lastInput > 1500) return;
    if (!webrecanIsAiItemPoints(item.querySelector(".rubricField-points")?.textContent)) return;
    if (pressed(item)) marked(item);
    else unmarked();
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
