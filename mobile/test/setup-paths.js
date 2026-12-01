// The shared mock boards (../../dashboard/test/mock-boards.js) are CommonJS files that `require('ws')`.
// Node looks for it next to that file, i.e. in dashboard/node_modules, which the Android CI job does not
// install. Point module resolution at THIS package's node_modules as well.
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mods = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');
process.env.NODE_PATH = [mods, process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
Module._initPaths();
