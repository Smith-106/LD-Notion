const { spawnSync } = require("child_process");
const env = { ...process.env, LD_VERIFY_STRICT: "1" };
const boundedCheckCode = "const fs=require('fs'); const os=require('os'); const path=require('path'); const { buildExtension } = require('./scripts/build-extension.js'); const outDir=fs.mkdtempSync(path.join(os.tmpdir(),'ld-notion-build-bounded-')); try { buildExtension({ manifestProfile: 'bounded_hosts', outDir }); } finally { fs.rmSync(outDir, { recursive: true, force: true }); }";
const steps = [
  ["verify:baseline", [process.execPath, ["scripts/verify-baseline.js"]]],
  ["verify:build", [process.execPath, ["scripts/verify-build.js"]]],
  ["build:extension", [process.execPath, ["scripts/build-extension.js", "--src", "dist/LinuxDo-Bookmarks-to-Notion.user.js"]]],
  ["verify:extension:bounded", [process.execPath, ["-e", boundedCheckCode]]],
  ["verify:bridge-extension", [process.execPath, ["scripts/verify-bridge-extension.js"]]],
  ["verify:extension:surfaces", [process.execPath, ["scripts/verify-extension-surfaces.js"]]],
  ["verify:equivalence", [process.execPath, ["scripts/verify-bundle-equivalence.js"]]],
];
for (const [label, [cmd, args]] of steps) {
  console.log("\n==> " + label);
  const r = spawnSync(cmd, args, { stdio: "inherit", env });
  if (r.error || r.signal || r.status !== 0) process.exit(r.status || 1);
}
console.log("\n✅ verify:delivery all passed");
