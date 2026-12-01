import { expect, test } from "bun:test";
import { readWebApiTarget, readWebEnv } from "./env";

test("shares the private runtime API address with the development proxy", () => {
  expect(readWebApiTarget({})).toBe("http://127.0.0.1:3000");
  const runtimeEnv = {
    KIPIVO_WEB_API_TARGET: "http://api.railway.internal:3000",
    KIPIVO_PUBLIC_URL: "https://kipivo.example.test",
    BETTER_AUTH_SECRET: "synthetic-private-value",
  };
  expect(readWebEnv(runtimeEnv).KIPIVO_WEB_API_TARGET).toBe(readWebApiTarget(runtimeEnv));
  expect(readWebEnv(runtimeEnv)).not.toHaveProperty("BETTER_AUTH_SECRET");
});
