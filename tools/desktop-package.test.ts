import { expect, test } from "vitest";
import { patchNumber, verifyVersion } from "./desktop-package";
test("patch order is numeric and stays on the 0.1 series", () => {
  const app = { identifier: "com.kipivo.desktop", name: "Kipivo", version: "0.1.10" };
  verifyVersion("0.1.10", app, "0.1.9");
  expect(() => verifyVersion("0.1.10", app, "0.1.11")).toThrow();
  expect(() => verifyVersion("0.1.10", { ...app, identifier: "wrong" })).toThrow();
  expect(() => verifyVersion("0.1.10", { ...app, name: "wrong" })).toThrow();
  expect(() => verifyVersion("0.1.9", app)).toThrow();
  for (const invalid of ["0.1.01", "0.1.1-dev", "0.2.0", "1.0.0"])
    expect(() => patchNumber(invalid)).toThrow();
});
