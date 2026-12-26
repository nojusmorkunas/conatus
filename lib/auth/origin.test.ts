import { afterEach, expect, test, vi } from "vitest";

import { configuredOrigin, getRequestOrigin } from "./origin";

afterEach(() => vi.unstubAllEnvs());

const request = new Request("http://internal:3000/api", {
  headers: { host: "tasks.example.com", "x-forwarded-host": "attacker.example", "x-forwarded-proto": "https" },
});

test("the configured address wins over the request's headers", () => {
  vi.stubEnv("PUBLIC_BASE_URL", "https://tasks.example.com/");
  expect(getRequestOrigin(request)).toBe("https://tasks.example.com");
  vi.stubEnv("PUBLIC_BASE_URL", "");
  vi.stubEnv("AUTH_URL", "https://tasks.example.com/api/auth");
  expect(configuredOrigin()).toBe("https://tasks.example.com");
});

test("emailed links have no address to fall back to", () => {
  vi.stubEnv("PUBLIC_BASE_URL", "");
  vi.stubEnv("AUTH_URL", "");
  expect(configuredOrigin()).toBeUndefined();
  expect(getRequestOrigin(request)).toBe("https://attacker.example");
});
