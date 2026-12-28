import { versionResponse } from "@kipivo/config/deployment";

export function readVersion() {
  return versionResponse(process.env);
}
