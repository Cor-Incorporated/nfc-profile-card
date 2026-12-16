/** Jest config for security tests that must load the real Firebase client. */
module.exports = {
  rootDir: "..",
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/security/**/*.test.js"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: {
          isolatedModules: true,
          esModuleInterop: true,
          jsx: "react-jsx",
          module: "commonjs",
          moduleResolution: "node",
          target: "es2020",
          strict: false,
        },
      },
    ],
  },
  transformIgnorePatterns: ["/node_modules/"],
};
