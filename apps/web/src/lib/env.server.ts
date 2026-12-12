import { defineEnv, env } from "@voidmix/env";

const upstream = env
  .url({ protocol: /^https?$/ })
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      /^https?:\/\//i.test(value) &&
      !url.username &&
      !url.password &&
      !/[?#]/.test(value)
    );
  })
  .transform((value) => value.replace(/\/+$/, ""))
  .default("http://127.0.0.1:3001");

export function loadWebEnv() {
  return defineEnv({ server: { API_UPSTREAM_URL: upstream } });
}
