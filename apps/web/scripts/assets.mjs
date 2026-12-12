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
// The Light AI in the browser (MediaPipe GenAI runs Gemma on the computer's graphics chip via WebGPU).
const gEntry = require.resolve('@mediapipe/tasks-genai');
const genai = gEntry.slice(0, gEntry.lastIndexOf('@mediapipe/tasks-genai') + '@mediapipe/tasks-genai'.length);
cpSync(path.join(genai, 'wasm'), 'public/mediapipe-genai', { recursive: true });
console.log('Copied icons, manifest, PowerSync workers and the AI runtime to public/');
