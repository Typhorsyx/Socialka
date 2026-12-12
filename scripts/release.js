#!/usr/bin/env node
'use strict';
// Usage: npm run release -- patch|minor|major|1.2.3
// Bumps the version in package.json/package-lock.json, commits, tags vX.Y.Z and pushes.
// The tag starts .github/workflows/release.yml, which builds exe/apk/ipa and publishes the GitHub Release.
const { execFileSync } = require('node:child_process');

// On Windows only npm (npm.cmd) needs a shell; git must NOT go through one, or a message
// like "Release v1.1.0" is split into separate arguments.
const needsShell = (cmd) => process.platform === 'win32' && cmd === 'npm';
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', shell: needsShell(cmd), ...opts });
const out = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', shell: needsShell(cmd) }).trim();

const bump = process.argv[2];
if (!bump || !/^(patch|minor|major|\d+\.\d+\.\d+)$/.test(bump)) {
  console.error('Usage: npm run release -- patch|minor|major|1.2.3');
  process.exit(1);
}
if (out('git', ['status', '--porcelain'])) {
  console.error('Working tree is not clean: commit or stash your changes first.');
  process.exit(1);
}
const branch = out('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
console.log(`Releasing from branch ${branch}`);

run('npm', ['version', bump, '--no-git-tag-version']);
const version = require('../package.json').version;
const tag = `v${version}`;
if (out('git', ['tag', '--list', tag])) {
  console.error(`Tag ${tag} already exists.`);
  run('git', ['checkout', '--', 'package.json', 'package-lock.json']);
  process.exit(1);
}
run('git', ['add', 'package.json', 'package-lock.json']);
run('git', ['commit', '-m', `Release ${tag}`]);
run('git', ['tag', '-a', tag, '-m', `Socialka ${tag}`]);
run('git', ['push', 'origin', branch]);
run('git', ['push', 'origin', tag]);
console.log(`\nDone. GitHub Actions is now building ${tag}; the Release appears in a few minutes:`);
console.log('https://github.com/Typhorsyx/Socialka/releases');
