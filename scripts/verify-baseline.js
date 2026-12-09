const { spawnSync } = require("child_process");
const path = require("path");
const vitestEntry = path.resolve(__dirname, "..", "node_modules", "vitest", "vitest.mjs");
const steps = [
  [process.execPath, [vitestEntry, "run"], {}],
  [process.execPath, ["tests/utils.test.js"], {}],
  [process.execPath, ["tests/logic-modules.test.js"], {}],
  [process.execPath, ["tests/notion-oauth.test.js"], {}],
  [process.execPath, ["--check", "LinuxDo-Bookmarks-to-Notion.user.js"], {}],
  [process.execPath, ["scripts/validate-userscript-ui.js"], {}],
  [process.execPath, ["tests/scan-dangling-refs.js"], {}],
  [process.execPath, ["scripts/arch-guard.js"], {}]
];
for (const [cmd, args, opts] of steps) {
  console.log("\n==> " + cmd + " " + args.join(" "));
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error || r.signal || r.status !== 0) process.exit(r.status || 1);
}
console.log("\n[PASS] verify:baseline");
