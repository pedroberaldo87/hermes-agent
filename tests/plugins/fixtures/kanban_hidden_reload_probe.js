// Behavioral probe for deferWhileHidden(): extracts the function from the shipped dashboard
// bundle and drives it with a fake document. Exits 0 and prints "PASS" when a hidden tab loads
// nothing and owes exactly one load on becoming visible.
// Run via: node kanban_hidden_reload_probe.js <path-to-bundle>
const fs = require("fs");

const src = fs.readFileSync(process.argv[2], "utf8");
const start = src.indexOf("function deferWhileHidden");
if (start === -1) { console.error("deferWhileHidden not found in bundle"); process.exit(1); }
let depth = 0, end = src.indexOf("{", start);
for (; end < src.length; end++) {
  if (src[end] === "{") depth++;
  else if (src[end] === "}") { depth--; if (depth === 0) break; }
}
eval(src.slice(start, end + 1));

const listeners = {};
const doc = {
  hidden: true,
  addEventListener(t, f) { listeners[t] = f; },
  removeEventListener(t) { delete listeners[t]; },
};
let loads = 0;
const gate = deferWhileHidden(doc, function () { loads++; });

gate.run();
gate.run();
if (loads !== 0) { console.error("FAIL: loaded while hidden"); process.exit(1); }
doc.hidden = false;
listeners["visibilitychange"]();
listeners["visibilitychange"]();
if (loads !== 1) { console.error("FAIL: expected one catch-up load, got " + loads); process.exit(1); }

console.log("PASS");
