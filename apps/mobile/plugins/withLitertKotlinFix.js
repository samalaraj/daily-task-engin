// Google's LiteRT-LM library (the small AI on Android) is built with a newer Kotlin than
// React Native uses. Its code works fine at run time; this tells the Kotlin compiler not to
// refuse it at build time. Applied to every Android project in the app.
const { withProjectBuildGradle } = require('expo/config-plugins');

const MARK = '// planahead: allow newer Kotlin metadata (LiteRT-LM)';
const BLOCK = `
${MARK}
allprojects {
  tasks.withType(org.jetbrains.kotlin.gradle.tasks.KotlinCompile).configureEach {
    compilerOptions.freeCompilerArgs.add("-Xskip-metadata-version-check")
  }
}
`;

module.exports = function withLitertKotlinFix(config) {
  return withProjectBuildGradle(config, (c) => {
    if (!c.modResults.contents.includes(MARK)) c.modResults.contents += BLOCK;
    return c;
  });
};
