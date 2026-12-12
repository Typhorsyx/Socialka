#!/usr/bin/env node
'use strict';
// npm run clean            - delete everything that can be rebuilt (to make the project small)
// npm run clean -- --dry   - only show what would be deleted
// Restore afterwards:  npm install  and  npx cap sync android
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dry = process.argv.includes('--dry');

// Only these exact paths inside the project. The root "build" folder (icon.ico) is NOT here on purpose.
const targets = [
  'node_modules',
  'dist',
  'ios',
  'android/.gradle',
  'android/build',
  'android/app/build',
  'android/.idea',
];

const sizeOf = (p) => {
  let total = 0;
  const walk = (q) => {
    let st;
    try { st = fs.lstatSync(q); } catch { return; }
    if (st.isDirectory()) { for (const name of fs.readdirSync(q)) walk(path.join(q, name)); } else total += st.size;
  };
  walk(p);
  return total;
};
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

const found = targets.map((t) => path.join(root, t)).filter((p) => fs.existsSync(p));
if (!found.length) { console.log('Nothing to delete, the project is already clean.'); process.exit(0); }

if (!dry) {
  // stop Gradle daemons, otherwise Windows keeps android/.gradle locked
  const gradlew = path.join(root, 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  if (fs.existsSync(gradlew)) spawnSync(gradlew, ['--stop'], { cwd: path.join(root, 'android'), stdio: 'ignore', shell: process.platform === 'win32' });
}

let freed = 0;
let failed = 0;
for (const p of found) {
  const rel = path.relative(root, p);
  const size = sizeOf(p);
  if (dry) { console.log(`would delete  ${rel}  (${mb(size)})`); freed += size; continue; }
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
    console.log(`deleted       ${rel}  (${mb(size)})`);
    freed += size;
  } catch (error) {
    failed += 1;
    console.log(`FAILED        ${rel}: ${error.code || error.message} (close Android Studio / the app and try again)`);
  }
}
console.log(`\n${dry ? 'Would free' : 'Freed'} about ${mb(freed)}.`);
if (!dry) console.log('Restore later with:  npm install   and   npx cap sync android');
process.exit(failed ? 1 : 0);
