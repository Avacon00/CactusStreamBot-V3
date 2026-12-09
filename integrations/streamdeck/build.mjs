import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const bundle = (outfile) => build({ entryPoints: [fileURLToPath(new URL('src/plugin.ts', import.meta.url))], bundle: true, platform: 'node', target: 'node20', format: 'esm', outfile, banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' } });

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await bundle('com.cactusstreambot.deck.sdPlugin/bin/plugin.js');
