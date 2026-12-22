const isDev = process.env.APP_VARIANT === "development";

module.exports = ({ config }) => ({
  ...config,
  name: isDev ? "Sup Dev" : config.name,
  scheme: isDev ? "supapp-dev" : config.scheme,
  ios: {
    ...config.ios,
    bundleIdentifier: isDev ? "com.supapp.app.dev" : config.ios.bundleIdentifier,
  },
  android: {
    ...config.android,
    package: isDev ? "com.supapp.app.dev" : config.android.package,
  },
  plugins: [
    ...(config.plugins || []),
    ["expo-dev-client", { addGeneratedScheme: isDev }],
  ],
});
