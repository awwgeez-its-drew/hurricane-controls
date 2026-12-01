// Assembles mobile/www from the shared dashboard UI (../dashboard/renderer), the phone layout CSS and
// the bundled bridge, then rewrites index.html for the phone. Nothing in www/ is committed.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const www = join(root, 'www');
const renderer = join(root, '..', 'dashboard', 'renderer');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
for (const f of readdirSync(renderer)) cpSync(join(renderer, f), join(www, f));
cpSync(join(root, 'src', 'mobile.css'), join(www, 'mobile.css'));

await build({
  entryPoints: [join(root, 'src', 'entry.js')],
  bundle: true, format: 'iife', target: 'es2020', minify: false, sourcemap: false,
  outfile: join(www, 'mobile-bundle.js'),
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  logLevel: 'warning',
});

let html = readFileSync(join(www, 'index.html'), 'utf8');
const swap = (from, to) => { if (!html.includes(from)) throw new Error('index.html changed: could not find ' + from.slice(0, 60)); html = html.replace(from, to); };
// The WebView loads its own bundled files, so the page may talk to its own origin and nothing else.
swap("connect-src 'none'", "connect-src 'self'");
swap('<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no">');
swap('<link rel="stylesheet" href="style.css">', '<link rel="stylesheet" href="style.css">\n<link rel="stylesheet" href="mobile.css">');
swap('<script src="util.js"></script>', '<script src="mobile-bundle.js"></script>\n<script src="util.js"></script>');
writeFileSync(join(www, 'index.html'), html);
console.log('built', www);
