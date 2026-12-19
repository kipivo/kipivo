import { oc, type RouterContractClient } from "@orpc/contract";
import { z } from "zod";

const viewer = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
});

export const contract = {
  me: oc.input(z.void()).output(viewer.nullable()),
};

export type Viewer = z.infer<typeof viewer>;
export type ApiClient = RouterContractClient<typeof contract>;
