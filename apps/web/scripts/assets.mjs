// Copies the icons and the install manifest from the original web app (web/),
// so the browser app stays an installable app with the same look.
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('public', { recursive: true });
cpSync('../../web/icons', 'public/icons', { recursive: true });
cpSync('../../web/manifest.json', 'public/manifest.json');
console.log('Copied icons and manifest to public/');
