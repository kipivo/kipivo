const { getDefaultConfig } = require("expo/metro-config");

// Expo's Metro config includes the monorepo workspace and package exports.
module.exports = getDefaultConfig(__dirname);
