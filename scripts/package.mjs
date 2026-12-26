// Usage: node scripts/package.mjs <win32-x64|linux-x64>
// Builds a .vsix holding the Claude Code binary of the given platform only.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const TARGETS = ['win32-x64', 'linux-x64'];
const target = process.argv[2];
if (!TARGETS.includes(target)) {
  console.error(`Usage: node scripts/package.mjs <${TARGETS.join('|')}>`);
  process.exit(1);
}

const SDK = 'node_modules/@anthropic-ai/claude-agent-sdk';
const { version } = JSON.parse(readFileSync(`${SDK}/package.json`, 'utf8'));
const binary = `${SDK}-${target}`;
const installed = existsSync(`${binary}/package.json`)
  ? JSON.parse(readFileSync(`${binary}/package.json`, 'utf8')).version
  : undefined;

if (installed !== version) {
  // npm installs only the current platform's binary, so fetch the other one by hand.
  const temp = mkdtempSync(path.join(tmpdir(), 'claude-binary-'));
  try {
    const spec = `@anthropic-ai/claude-agent-sdk-${target}@${version}`;
    execFileSync(`npm install --prefix "${temp}" --force --no-audit --no-fund ${spec}`, { shell: true, stdio: 'inherit' });
    rmSync(binary, { recursive: true, force: true });
    cpSync(path.join(temp, binary), binary, { recursive: true });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const ignoreFile = path.join(mkdtempSync(path.join(tmpdir(), 'vsce-ignore-')), '.vscodeignore');
writeFileSync(ignoreFile, `${readFileSync('.vscodeignore', 'utf8')}\n!${binary}/**\n`);
try {
  execFileSync(
    `npx vsce package --target ${target} --allow-missing-repository --skip-license --ignoreFile "${ignoreFile}"`,
    { shell: true, stdio: 'inherit' },
  );
} finally {
  rmSync(path.dirname(ignoreFile), { recursive: true, force: true });
}
