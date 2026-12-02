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
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** One run of the script on a stand-in page. `frames` maps a path to the autograder score the frame there would show. */
async function setup({ points = "-19.0", enabled = true, boxValue = "", pathname = "/courses/1/questions/20/submissions/501/grade", frames = { "/courses/1/questions/19/submissions/500/grade": "100.0" } } = {}) {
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
  const document = {
    documentElement: {},
    body: { append(frame) { frameRequests.push(frame.src); frame.load(frames[frame.src] ?? null); } },
    getElementById: (id) => (id === "pointAdjustment" ? box : null),
    querySelectorAll: () => [],
    createElement: () => {
      const handlers = {};
      const frame = {
        style: {}, setAttribute() {}, remove() {}, addEventListener: (t, f) => (handlers[t] = f), className: "",
        load(score) {
          frame.contentDocument = {
            body: { textContent: score === null ? "Code Quality" : "Autograder Results" },
            querySelector: () => (score === null ? null : { textContent: score }),
          };
          handlers.load();
        },
      };
      return frame;
    },
    addEventListener: (type, fn) => (listeners[type] = fn),
  };
  const context = {
    document,
    location: { pathname },
    chrome: { storage: { sync: { get: async (d) => ({ ...d, aiAdjustment: enabled }) }, onChanged: { addListener() {} } } },
    MutationObserver: class { constructor(fn) { observe = fn; } observe() {} },
    HTMLInputElement: { prototype: { value: null } },
    window: { scrollX: 0, scrollY: 0, scrollTo() {} },
    Event: class { constructor(type) { this.type = type; } },
    Object, Date, Math, Promise, Map, String, Number, console, setTimeout, clearTimeout, setInterval, clearInterval, URL,
  };
  // the value setter the script borrows from the real input prototype
  Object.defineProperty(context.HTMLInputElement.prototype, "value", { set(v) { box.value = v; }, get: () => box.value });
  vm.createContext(context);
  vm.runInContext(`${settingsSource}\n${scriptSource}`, context);
  await wait();
  const press = async (on, { user = true } = {}) => {
    if (user) listeners.click();
    item.key.attrs["aria-pressed"] = String(on);
    observe([{ target: item.key }]);
    await wait(60);
  };
  return { box, press, frameRequests };
}

{
  const t = await setup();
  await t.press(true);
  assert.equal(t.box.value, "-100", "ticking fills minus the autograder score");
  assert.deepEqual(t.frameRequests, ["/courses/1/questions/19/submissions/500/grade"]);
  assert.ok(t.box.events.includes("input") && t.box.events.includes("change") && t.box.events.includes("blur"), "the page is told, and the box is left so it saves");
  assert.equal(t.box.focusOptions?.preventScroll, true, "focusing the box doesn't scroll to it");
  await t.press(false);
  assert.equal(t.box.value, "", "unticking clears what was filled");
  await t.press(true);
  assert.equal(t.box.value, "-100");
  assert.equal(t.frameRequests.length, 1, "the autograder page is only loaded once per page");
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
