// Expo understands this monorepo by itself (shared screens live in packages/core).
const { getDefaultConfig } = require('expo/metro-config');
module.exports = getDefaultConfig(__dirname);
