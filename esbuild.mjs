import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

const production = process.argv.includes('--production');
const common = {
  bundle: true,
  minify: production,
  sourcemap: production ? false : 'linked',
  logLevel: 'info',
};

await rm('dist', { recursive: true, force: true });

await Promise.all([
  build({
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    // The SDK is an ES module that locates its native binary relative to itself,
    // so it stays in node_modules and is loaded with import().
    external: ['vscode', '@anthropic-ai/claude-agent-sdk'],
  }),
  build({
    ...common,
    entryPoints: ['src/webview/main.ts'],
    outfile: 'dist/webview/main.js',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
  }),
]);
