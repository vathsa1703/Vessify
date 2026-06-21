import type { Config } from "jest";

const config: Config = {
  // ts-jest ESM preset so `import` syntax works in test files
  preset: "ts-jest/presets/default-esm",
  testEnvironment: "node",
  extensionsToTreatAsEsm: [".ts"],

  // Resolve .ts files without the .js extension suffix
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },

  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        useESM: true,
        tsconfig: {
          // Relax exactOptionalPropertyTypes for test mocks
          exactOptionalPropertyTypes: false,
        },
      },
    ],
  },

  setupFilesAfterEnv: ["./tests/setup.ts"],
  testMatch: ["**/tests/**/*.test.ts"],
  testTimeout: 10000,

  // Coverage configuration
  collectCoverageFrom: [
    "src/**/*.ts",
    "!src/index.ts",   // entry point — not unit-testable in isolation
  ],
  coverageThreshold: {
    global: {
      statements: 75,
      branches:   70,
      functions:  75,
      lines:      75,
    },
  },
  coverageReporters: ["text", "lcov"],
};

export default config;
