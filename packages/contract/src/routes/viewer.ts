import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { authCapabilities, serviceCapabilities, viewer } from "../schemas.js";

export const authCapabilitiesContract = oc
  .meta(
    openapi({
      method: "GET",
      path: "/auth/capabilities",
      tags: ["Auth"],
      summary: "Get enabled authentication capabilities",
    }),
  )
  .output(authCapabilities);

export const capabilitiesContract = oc
  .meta(
    openapi({
      method: "GET",
      path: "/capabilities",
      tags: ["System"],
      summary: "Get enabled sign-in methods and account services",
    }),
  )
  .output(serviceCapabilities);

export const meContract = oc
  .meta(
    openapi({
      method: "GET",
      path: "/me",
      tags: ["Account"],
      summary: "Get the current authenticated viewer",
    }),
  )
  .output(viewer.nullable());
