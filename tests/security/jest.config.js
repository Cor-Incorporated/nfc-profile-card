const path = require("path");

module.exports = {
  rootDir: path.join(__dirname, "../.."),
  testEnvironment: "node",
  setupFiles: ["<rootDir>/tests/security/env.js"],
  testMatch: ["<rootDir>/tests/security/**/*.test.ts"],
  testTimeout: 60000,
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: {
          esModuleInterop: true,
          jsx: "react-jsx",
          module: "commonjs",
          moduleResolution: "node",
          strict: false,
          skipLibCheck: true,
          baseUrl: ".",
          paths: { "@/*": ["src/*"] },
        },
      },
    ],
  },
  transformIgnorePatterns: ["node_modules/(?!(firebase|@firebase)/)"],
};
