// The app imports the shared core from ../src (the editor port, tested with node --test),
// and bundles the LUTs and grain tiles from ../assets.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const root = path.resolve(__dirname, '..');
config.watchFolders = [root];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
config.resolver.assetExts.push('lut', 'rgb');
module.exports = config;
