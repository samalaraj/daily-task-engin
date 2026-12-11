// Makes the Android release build sign with your own key (from gradle.properties PLANAHEAD_*),
// instead of the shared debug key. Used by the Android workflow when the secrets are set.
const fs = require('fs');
const path = require('path');
const file = path.join(process.cwd(), 'app', 'build.gradle');
let g = fs.readFileSync(file, 'utf8');
if (!g.includes('PLANAHEAD_STORE_FILE')) {
  g = g.replace(/signingConfigs\s*\{/, `signingConfigs {
        release {
            storeFile file(PLANAHEAD_STORE_FILE)
            storePassword PLANAHEAD_STORE_PASSWORD
            keyAlias PLANAHEAD_KEY_ALIAS
            keyPassword PLANAHEAD_KEY_PASSWORD
        }`);
  g = g.replace(/(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/, '$1signingConfig signingConfigs.release');
  fs.writeFileSync(file, g);
}
console.log('Release builds will be signed with your own key.');
