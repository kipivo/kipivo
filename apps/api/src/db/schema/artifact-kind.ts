import { artifactKind } from "@kipivo/protocol";
import { pgEnum } from "drizzle-orm/pg-core";

export const artifactType = pgEnum("artifact_kind", artifactKind.enum);
