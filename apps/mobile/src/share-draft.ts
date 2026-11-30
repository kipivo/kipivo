import Constants from "expo-constants";
import { randomUUID } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { clearSharedPayloads, getSharedPayloads } from "expo-sharing";
import { attachmentMime, maxFileBytes } from "@kipivo/protocol";

export type SharedDraft = {
  text: string;
  image?: { file: File; mime: "image/png" | "image/jpeg" | "image/webp" };
};

export async function readSharedDraft(): Promise<SharedDraft> {
  const payloads = getSharedPayloads();
  const draft: SharedDraft = {
    text: payloads
      .filter(({ shareType }) => shareType === "text" || shareType === "url")
      .map(({ value }) => value)
      .join("\n")
      .replaceAll("\0", "")
      .slice(0, 32_000),
  };
  try {
    const image = payloads.find(({ shareType }) => shareType === "image");
    const mime = attachmentMime.safeParse(image?.mimeType);
    if (
      image &&
      mime.success &&
      (mime.data === "image/png" || mime.data === "image/jpeg" || mime.data === "image/webp") &&
      image.value.startsWith("content://")
    ) {
      const authority = URL.parse(image.value)?.hostname;
      const own = Constants.expoConfig?.android?.package ?? "com.kipivo.mobile";
      if (!authority || authority === own || authority.startsWith(own + ".")) return draft;
      const source = new File(image.value);
      if (source.size > 0 && source.size <= maxFileBytes) {
        const file = new File(
          Paths.cache,
          `kipivo-share-${randomUUID()}.${mime.data.split("/")[1]}`,
        );
        await source.copy(file);
        if (file.size > 0 && file.size <= maxFileBytes) draft.image = { file, mime: mime.data };
        else if (file.exists) file.delete();
      }
    }
  } finally {
    clearSharedPayloads();
  }
  return draft;
}
