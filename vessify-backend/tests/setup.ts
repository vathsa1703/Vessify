// tests/setup.ts
// Runs after Jest is initialised. Silences noisy console output.
import { jest, beforeAll, afterAll } from "@jest/globals";
const originalError = console.error.bind(console);
beforeAll(() => {
  jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    // Allow genuine test failures to surface; suppress library noise
    const msg = String(args[0] ?? "");
    if (msg.includes("[requireAuth]") || msg.includes("[POST /extract]")) return;
    originalError(...args);
  });
});
afterAll(() => {
  jest.restoreAllMocks();
});
