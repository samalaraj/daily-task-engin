// Copies the icons and the install manifest from the original web app (web/),
// so the browser app stays an installable app with the same look.
import { cpSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

mkdirSync('public', { recursive: true });
cpSync('../../web/icons', 'public/icons', { recursive: true });
cpSync('../../web/manifest.json', 'public/manifest.json');
// The small AI in the browser (MediaPipe GenAI runs Gemma on the computer's graphics chip via WebGPU).
const require = createRequire(import.meta.url);
const entry = require.resolve('@mediapipe/tasks-genai');
const genai = entry.slice(0, entry.lastIndexOf('@mediapipe/tasks-genai') + '@mediapipe/tasks-genai'.length);
cpSync(path.join(genai, 'wasm'), 'public/mediapipe-genai', { recursive: true });
console.log('Copied icons, manifest and the AI runtime to public/');
