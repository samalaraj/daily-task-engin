// Copies the icons and the install manifest from the original web app (web/),
// so the browser app stays an installable app with the same look,
// and PowerSync's database workers, which the browser loads as separate files.
import { cpSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

mkdirSync('public', { recursive: true });
cpSync('../../web/icons', 'public/icons', { recursive: true });
cpSync('../../web/manifest.json', 'public/manifest.json');
const require = createRequire(import.meta.url);
const entry = require.resolve('@powersync/web');
const psDir = entry.slice(0, entry.lastIndexOf('@powersync/web') + '@powersync/web'.length);
cpSync(path.join(psDir, 'dist', 'worker'), 'public/@powersync', { recursive: true });
console.log('Copied icons, manifest and PowerSync workers to public/');
