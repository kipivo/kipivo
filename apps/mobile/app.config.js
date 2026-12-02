module.exports = ({ config }) => {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  const internalPreview = process.env.KIPIVO_PR_PREVIEW === "1";
  return {
    ...config,
    android: { ...config.android, ...(googleServicesFile && { googleServicesFile }) },
    plugins: internalPreview ? [...config.plugins, "expo-widgets"] : config.plugins,
    extra: { ...config.extra, runActivityPreview: internalPreview },
  };
};
