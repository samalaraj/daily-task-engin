// Sets the Android build number (versionCode) before building. Used by the Android workflow.
const fs = require('fs');
const path = require('path');
const [buildNumber] = process.argv.slice(2);
const file = path.join(__dirname, '..', 'app.json');
const app = JSON.parse(fs.readFileSync(file, 'utf8'));
if (buildNumber) app.expo.android.versionCode = Number(buildNumber);
fs.writeFileSync(file, JSON.stringify(app, null, 2) + '\n');
console.log(`Android version ${app.expo.version}, build ${app.expo.android.versionCode}`);
