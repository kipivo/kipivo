export const productionApi = "https://api.kipivo.com";
export const localApi = "http://127.0.0.1:3001";
export function allowedEndpoint(url: unknown, development: boolean) {
  return url === productionApi || (development && (url === "" || url === localApi));
}
// Only the development server and explicitly built local test bundles can use loopback.
export const allowLocal = import.meta.env?.DEV || import.meta.env?.VITE_KIPIVO_LOCAL === "1";
