// Sets the iPhone bundle id and build number before building (used by the TestFlight workflow).
const fs = require('fs');
const path = require('path');
const [bundleId, buildNumber] = process.argv.slice(2);
const file = path.join(__dirname, '..', 'app.json');
const app = JSON.parse(fs.readFileSync(file, 'utf8'));
if (bundleId) app.expo.ios.bundleIdentifier = bundleId;
if (buildNumber) app.expo.ios.buildNumber = String(buildNumber);
fs.writeFileSync(file, JSON.stringify(app, null, 2) + '\n');
console.log(`iOS bundle ${app.expo.ios.bundleIdentifier}, build ${app.expo.ios.buildNumber}`);
