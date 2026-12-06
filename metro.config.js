// Learn more: https://docs.expo.dev/guides/customizing-metro/
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

// react-native-gifted-charts статически требует 'react-native-linear-gradient'
// (нативный модуль, ломает Expo Go). Перенаправляем на expo-linear-gradient,
// который экспортирует совместимый LinearGradient и работает в Expo Go.
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  'react-native-linear-gradient': path.resolve(
    __dirname,
    'node_modules/expo-linear-gradient'
  ),
};

// expo-sqlite loads its WebAssembly module and worker in the browser.
if (!config.resolver.assetExts.includes('wasm')) {
  config.resolver.assetExts.push('wasm');
}
const enhanceMiddleware = config.server.enhanceMiddleware;
config.server.enhanceMiddleware = (middleware, server) => {
  const enhanced = enhanceMiddleware ? enhanceMiddleware(middleware, server) : middleware;
  return (req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    return enhanced(req, res, next);
  };
};

module.exports = config;
