import { docs } from "collections/server";
import { createFromSource } from "fumadocs-core/search/server";
import { loader } from "fumadocs-core/source";
import { i18n } from "./i18n";
import { resolveDocIcon } from "./icons";

export const source = loader({
  baseUrl: "/",
  i18n,
  icon: resolveDocIcon,
  source: docs.toFumadocsSource(),
});

export const searchServer = createFromSource(source);
