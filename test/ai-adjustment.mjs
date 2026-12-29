// Runs src/ai-adjustment.js against stand-ins for the page: ticking "This code seems like AI" fills the Point Adjustment
// with minus the autograder's score, unticking clears it, and it never overwrites what a grader typed.
// Usage: node test/ai-adjustment.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const settingsSource = readFileSync(resolve(root, "src/settings.js"), "utf8");
const scriptSource = readFileSync(resolve(root, "src/ai-adjustment.js"), "utf8");
const today = (() => { const d = new Date(); return `${d.getMonth() + 1}/${d.getDate()}`; })();
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** One run of the script on a stand-in page. `frames` maps a path to the autograder score the frame there would show. */
async function setup({ roster = [{ name: "Jack Johnson", sections: ["C S 110-003: How to Program"] }], lockOn = false, lockResult = { ok: true }, points = "-19.0", configured = true, owner = "Jack Johnson", ta = "Ada   Lovelace", reply = { ok: true, added: true, entry: "E" }, enabled = true, boxValue = "", pathname = "/courses/1/questions/20/submissions/501/grade", frames = { "/courses/1/questions/19/submissions/500/grade": "100.0" } } = {}) {
  const listeners = {};
  const box = { value: boxValue, events: [], dispatchEvent(e) { this.events.push(e.type); }, focus(options) { this.events.push("focus"); this.focusOptions = options; }, blur() { this.events.push("blur"); }, parentElement: null };
  const item = {
    points,
    key: { attrs: { "aria-pressed": "false" }, getAttribute(n) { return this.attrs[n]; }, classList: { contains: (c) => c === "rubricItem--key" } },
    querySelector(sel) {
      if (sel === ".rubricItem--key") return this.key;
      return sel === ".rubricField-points" ? { textContent: this.points } : null;
    },
  };
  item.key.closest = () => item;
  let observe;
  const frameRequests = [];
  const messages = []; // what was sent to the background script
  const locks = []; // the times the assignment was locked
  const shown = []; // elements put on the page (the note dialog, the toasts)
  const element = (tag) => {
    const node = {
      tag, className: "", textContent: "", children: [], handlers: {}, disabled: false, value: "", removed: false,
      append(...kids) { node.children.push(...kids); },
      replaceChildren(...kids) { node.children = kids; node.textContent = kids.map((k) => (typeof k === "string" ? k : k.textContent)).join(""); },
      addEventListener(type, fn) { (node.handlers[type] ??= []).push(fn); },
      setAttribute() {}, focus() {},
      remove() { node.removed = true; },
      click() { for (const fn of node.handlers.click ?? []) fn({ target: node }); },
      fire(type, event = {}) { for (const fn of node.handlers[type] ?? []) fn({ stopPropagation() {}, ...event }); },
    };
    return node;
  };
  const find = (root, className) => {
    if (root.className.split(" ").includes(className)) return root;
    for (const kid of root.children) {
      const found = typeof kid === "string" ? null : find(kid, className);
      if (found) return found;
    }
    return null;
  };
  const document = {
    documentElement: {},
    body: {
      append(node) {
        if (node.load) {
          frameRequests.push(node.src);
          node.load(frames[node.src] ?? (node.src.endsWith("/memberships") && roster ? { roster } : null));
        } else shown.push(node);
      },
    },
    getElementById: (id) => (id === "pointAdjustment" ? box : null),
    querySelectorAll: (selector) => (selector === ".rubricItem" ? [item] : []),
    querySelector(selector) {
      if (selector === ".sidebar-hello-name") return ta === null ? null : { textContent: ta };
      if (selector === ".webrecan-notetoast") return [...shown].reverse().find((n) => n.className.includes("webrecan-notetoast") && !n.removed) ?? null;
      return null;
    },
    createElement: (tag) => {
      if (tag !== "iframe") return element(tag);
      const handlers = {};
      const frame = {
        style: {}, setAttribute() {}, remove() {}, addEventListener: (t, f) => (handlers[t] = f), className: "",
        load(score) {
          if (score && typeof score === "object") { // the roster: rows of { name, sections }
            const rows = score.roster.map(({ name, sections }) => {
              const spans = sections.map((textContent) => ({ textContent }));
              const row = { textContent: `${name} ${sections.join(" ")}`, querySelectorAll: () => spans };
              spans.forEach((span) => (span.closest = () => row));
              return { row, spans };
            });
            frame.contentDocument = { body: { textContent: "Roster" }, querySelectorAll: () => rows.flatMap((r) => r.spans) };
            handlers.load();
            return;
          }
          frame.contentDocument = {
            body: { textContent: score === null ? "Code Quality" : "Autograder Results" },
            querySelector: () => (score === null ? null : { textContent: score }),
          };
          handlers.load();
        },
      };
      return frame;
    },
    addEventListener: (type, fn) => { if (type === "click") listeners[type] = fn; },
    removeEventListener() {},
  };
  const context = {
    document,
    location: { origin: "https://www.gradescope.com", pathname },
    page: { owner: owner === null ? null : { name: owner }, assignmentTitle: "Homework 4c: Program Arguments | Gradescope" },
    chrome: {
      storage: {
        sync: { get: async (d) => ({ ...d, aiAdjustment: enabled }) },
        onChanged: { addListener() {} },
      },
      runtime: { sendMessage: async (message) => (message.type === "ai-note-status" ? { ok: true, configured } : (messages.push(message), reply)) },
    },
    lockResubmission: async (options) => { locks.push({ ...options }); return lockResult; },
    MutationObserver: class { constructor(fn) { observe = fn; } observe() {} },
    HTMLInputElement: { prototype: { value: null } },
    window: { scrollX: 0, scrollY: 0, scrollTo() {} },
    Event: class { constructor(type) { this.type = type; } },
    Object, Date, Math, Promise, Map, String, Number, console, setTimeout, clearTimeout, setInterval, clearInterval, URL,
  };
  // the value setter the script borrows from the real input prototype
  Object.defineProperty(context.HTMLInputElement.prototype, "value", { set(v) { box.value = v; }, get: () => box.value });
  vm.createContext(context);
  vm.runInContext(`${settingsSource}\n${(lockOn ? scriptSource.replace("LOCK_AFTER_NOTE = false", "LOCK_AFTER_NOTE = true") : scriptSource).replace(", 20000)", ", 400)")}`, context); // (the roster wait is shortened)
  await wait();
  const press = async (on, { user = true } = {}) => {
    if (user) listeners.click();
    item.key.attrs["aria-pressed"] = String(on);
    observe([{ target: item.key }]);
    await wait(60);
  };
  const dialog = () => shown.find((n) => n.className === "webrecan-notedialog" && !n.removed) ?? null;
  return { box, press, frameRequests, messages, locks, shown, dialog, find, toast: () => document.querySelector(".webrecan-notetoast") };
}

{
  const t = await setup();
  await t.press(true);
  assert.equal(t.box.value, "-100", "ticking fills minus the autograder score");
  assert.deepEqual(t.frameRequests, ["/courses/1/questions/19/submissions/500/grade", "/courses/1/memberships"], "the autograder page, and the roster (for the section) once the note is asked for");
  assert.ok(t.box.events.includes("input") && t.box.events.includes("change") && t.box.events.includes("blur"), "the page is told, and the box is left so it saves");
  assert.equal(t.box.focusOptions?.preventScroll, true, "focusing the box doesn't scroll to it");
  await t.press(false);
  assert.equal(t.box.value, "", "unticking clears what was filled");
  await t.press(true);
  assert.equal(t.box.value, "-100");
  assert.equal(t.frameRequests.filter((path) => path.includes("/questions/")).length, 1, "the autograder page is only loaded once per page");
}
{
  const t = await setup();
  await t.press(true);
  t.box.value = "-100.0"; // Gradescope shows the saved value with a decimal
  await t.press(false);
  assert.equal(t.box.value, "", "unticking still clears it when the saved value is shown as -100.0");
}
{
  const t = await setup();
  await t.press(true);
  t.box.value = "−100.0"; // Gradescope writes its minus sign as "−"
  await t.press(false);
  assert.equal(t.box.value, "", "unticking clears it when the saved value uses Gradescope's minus sign");
}
{
  const t = await setup({ points: "-9.0", frames: { "/courses/1/questions/19/submissions/500/grade": "10.0" } }); // a smaller scale
  await t.press(true);
  assert.equal(t.box.value, "-10");
  t.box.value = "−10.0";
  await t.press(false);
  assert.equal(t.box.value, "", "the -9 item clears it too");
}
{
  const t = await setup({ boxValue: "-100" }); // the box already held it when the page opened (reloaded since it was filled)
  await t.press(true);
  assert.equal(t.box.value, "-100");
  await t.press(false);
  assert.equal(t.box.value, "", "after a reload, a box holding minus the autograder's score is still cleared");
}
{
  const t = await setup();
  await t.press(true);
  t.box.value = "-60"; // the grader changed it by hand
  await t.press(false);
  assert.equal(t.box.value, "-60", "a value the grader changed is left alone");
}
{
  const t = await setup({ points: "-18.0" });
  await t.press(true);
  assert.equal(t.box.value, "-100", "the -18 item does the same");
}
{
  const t = await setup({ points: "-8.0" });
  await t.press(true);
  assert.equal(t.box.value, "-100", "the -8 item fills the Point Adjustment too");
  assert.equal(t.dialog(), null, "and, like -18, doesn't ask for a note");
}
{
  const t = await setup({ points: "-9.0" });
  await t.press(true);
  assert.equal(t.box.value, "-100", "the -9 item fills the Point Adjustment");
  assert.ok(t.dialog(), "and, like -19, asks for a note");
}
{
  const t = await setup({ points: "-5.0" });
  await t.press(true);
  assert.equal(t.box.value, "", "other rubric items are left alone");
  assert.deepEqual(t.frameRequests, []);
}
{
  const t = await setup({ boxValue: "-5" });
  await t.press(true);
  assert.equal(t.box.value, "-5", "a value the grader typed is never overwritten");
  await t.press(false);
  assert.equal(t.box.value, "-5", "and not cleared");
}
{
  const t = await setup();
  await t.press(true, { user: false });
  assert.equal(t.box.value, "", "a redraw the grader didn't cause (moving to another student) is ignored");
  assert.deepEqual(t.frameRequests, []);
}
{
  const t = await setup({ enabled: false });
  await t.press(true);
  assert.equal(t.box.value, "", "switched off in the popup: nothing happens");
}
{
  const t = await setup({ frames: { "/courses/1/questions/19/submissions/500/grade": null } });
  await t.press(true);
  assert.equal(t.box.value, "", "a page that isn't the autograder's (or has no total) is not used");
}
{
  const t = await setup({ frames: { "/courses/1/questions/19/submissions/500/grade": "0.0" } });
  await t.press(true);
  assert.equal(t.box.value, "", "an autograder score of 0 leaves nothing to take off");
}
{
  const t = await setup({ pathname: "/courses/1/assignments/2/submissions/3" });
  await t.press(true);
  assert.equal(t.box.value, "", "only on grade pages");
}
console.log("ok   the AI rubric item fills and clears the Point Adjustment");

// ---- the note for the sheet ----
const type = (t, text) => {
  const input = t.find(t.dialog(), "note");
  input.value = text;
  input.fire("input");
};
{
  const t = await setup();
  await t.press(true);
  const dialog = t.dialog();
  assert.ok(dialog, "marking the -19 item asks for a note");
  const save = t.find(dialog, "save");
  assert.equal(save.disabled, true, "nothing to save until a note is typed");
  type(t, "  Inline   Code Completion ");
  assert.equal(save.disabled, false);
  save.click();
  await wait();
  assert.deepEqual(t.messages.map((m) => ({ ...m })), [
    { type: "ai-note", student: "Jack Johnson (003)", entry: `Assignment: Homework 4c\n\nNote: Inline Code Completion\n\nTA: Ada L\nDate: (${today})\nView submission`, url: "https://www.gradescope.com/courses/1/questions/20/submissions/501/grade" },
  ]);
  assert.equal(t.dialog(), null, "the prompt closes once saved");
  assert.deepEqual(t.locks, [], "the assignment isn't locked (that is turned off)");
  assert.equal(t.toast().textContent, "Added to the sheet.");
  await t.press(false);
  assert.equal(t.messages.length, 1, "unmarking the item doesn't touch the sheet");
}
{
  const t = await setup();
  await t.press(true);
  type(t, "x");
  t.find(t.dialog(), "note").fire("keydown", { key: "Enter" });
  await wait();
  assert.equal(t.messages.length, 1, "Enter saves");
}
{
  const t = await setup();
  await t.press(true);
  t.find(t.dialog(), "skip").click();
  assert.equal(t.dialog(), null, "Skip closes the prompt");
  assert.equal(t.messages.length, 0, "and sends nothing");
  assert.equal(t.box.value, "-100", "the Point Adjustment is filled either way");
}
{
  const t = await setup({ points: "-18.0" });
  await t.press(true);
  assert.equal(t.dialog(), null, "the -18 item doesn't ask for a note");
  assert.equal(t.box.value, "-100", "but still fills the Point Adjustment");
}
{
  const t = await setup({ configured: false });
  await t.press(true);
  assert.equal(t.dialog(), null, "no sheet set up: no prompt");
  assert.match(t.toast().textContent, /src\/background\.js/, "it says where to set it up");
}
{
  const t = await setup({ reply: { ok: false, error: "Wrong secret." } });
  await t.press(true);
  type(t, "x");
  t.find(t.dialog(), "save").click();
  await wait();
  assert.ok(t.dialog(), "a failed save keeps the prompt open");
  assert.match(t.find(t.dialog(), "problem").textContent, /Wrong secret/);
  assert.equal(t.find(t.dialog(), "save").disabled, false, "so it can be tried again");
}
{
  const t = await setup({ reply: { ok: true, added: false, duplicate: true } });
  await t.press(true);
  type(t, "x");
  t.find(t.dialog(), "save").click();
  await wait();
  assert.equal(t.toast().textContent, "That note is already in the sheet.");
}
{
  const t = await setup({ roster: [{ name: "Someone Else", sections: ["C S 110-001: How to Program"] }] });
  await t.press(true);
  type(t, "x");
  t.find(t.dialog(), "save").click();
  await wait(700);
  assert.equal(t.messages[0].student, "Jack Johnson", "a student who isn't on the roster page is filed under just their name");
  assert.equal(t.toast().textContent, "Added to the sheet (without a section: it wasn't on the roster).");
}
{
  const t = await setup({ lockOn: true });
  await t.press(true);
  type(t, "x");
  t.find(t.dialog(), "save").click();
  await wait();
  assert.deepEqual(t.locks, [{ confirmFirst: false }], "with locking on, it locks the assignment without asking again");
  assert.equal(t.toast().textContent, "Added to the sheet and the assignment is locked.");
}
{
  const t = await setup({ lockOn: true, lockResult: { ok: false, error: "HTTP 500" } });
  await t.press(true);
  type(t, "x");
  t.find(t.dialog(), "save").click();
  await wait();
  assert.equal(t.toast().textContent, "Added to the sheet, but the assignment wasn't locked: HTTP 500");
  assert.ok(t.toast().className.includes("error"), "a failed lock is shown as an error");
}
{
  const t = await setup({ lockOn: true, reply: { ok: false, error: "nope" } });
  await t.press(true);
  type(t, "x");
  t.find(t.dialog(), "save").click();
  await wait();
  assert.deepEqual(t.locks, [], "nothing is locked when the note wasn't saved");
}
{
  const t = await setup({ ta: null });
  await t.press(true);
  type(t, "x");
  assert.match(t.find(t.dialog(), "problem").textContent, /your name/, "it says what couldn't be read");
  assert.equal(t.find(t.dialog(), "save").disabled, true, "and doesn't save a note with a missing part");
}
{
  const t = await setup({ owner: null });
  await t.press(true);
  type(t, "x");
  assert.match(t.find(t.dialog(), "problem").textContent, /student/);
  assert.equal(t.find(t.dialog(), "save").disabled, true);
}
console.log("ok   the -19 item asks for a note and sends it to the sheet");
