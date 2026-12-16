const nextJest = require("next/jest");

const createJestConfig = nextJest({ dir: "./" });

// This suite talks to the Firestore and Auth emulators. It must not use the
// Firebase mocks installed by the root Jest setup.
const customJestConfig = {
  rootDir: "..",
  testEnvironment: "jsdom",
  setupFiles: ["<rootDir>/security/setup-env.js"],
  testMatch: ["<rootDir>/security/**/*.test.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
    "\\.(css|less|sass|scss)$": "identity-obj-proxy",
    "^react$": "<rootDir>/node_modules/next/dist/compiled/react/index.js",
    "^react/jsx-runtime$":
      "<rootDir>/node_modules/next/dist/compiled/react/jsx-runtime.js",
    "^react/jsx-dev-runtime$":
      "<rootDir>/node_modules/next/dist/compiled/react/jsx-dev-runtime.js",
  },
  testPathIgnorePatterns: ["<rootDir>/.next/", "<rootDir>/node_modules/"],
  transformIgnorePatterns: [
    "/node_modules/(?!(firebase|@firebase|jose|jwks-rsa)/)",
  ],
};

module.exports = async () => {
  const config = await createJestConfig(customJestConfig)();
  config.transformIgnorePatterns = [
    "/node_modules/(?!(firebase|@firebase|jose|jwks-rsa)/)",
    "^.+\\.module\\.(css|sass|scss)$",
  ];
  return config;
};
