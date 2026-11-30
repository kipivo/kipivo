import { attachmentRemove, attachmentOpen, attachmentFileInfo } from "@kipivo/i18n/messages";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { useLocale } from "@kipivo/i18n";
import {
  attachmentMime,
  maxAttachmentCount,
  maxFileBytes,
  maxRunAttachmentBytes,
  type FileMetadata,
} from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { getDocumentAsync } from "expo-document-picker";
import { File, Directory, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import {
  launchCameraAsync,
  launchImageLibraryAsync,
  requestCameraPermissionsAsync,
  type ImagePickerAsset,
} from "expo-image-picker";
import { useRef, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { useSession } from "./session";
import { Action, Body, useCopy } from "./ui";

type Candidate = { uri: string; name: string; mimeType?: string };

function localFile(candidate: Candidate) {
  const file = new File(candidate.uri);
  return {
    file,
    filename: candidate.name,
    mime: attachmentMime.safeParse(candidate.mimeType ?? file.type),
  };
}

async function photo(asset: ImagePickerAsset): Promise<Candidate> {
  const name = asset.fileName ?? "photo.jpg";
  if (asset.mimeType?.startsWith("image/") && attachmentMime.safeParse(asset.mimeType).success)
    return { name, uri: asset.uri, mimeType: asset.mimeType };
  const rendered = await ImageManipulator.manipulate(asset.uri).renderAsync();
  const jpeg = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  return { uri: jpeg.uri, name: `${name.replace(/\.[^.]+$/, "")}.jpg`, mimeType: "image/jpeg" };
}

export function useAttachments() {
  const { client, workspaceId } = useSession();
  const t = useCopy();
  const locale = useLocale();
  const [files, setFiles] = useState<FileMetadata[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);

  async function pick(source: "document" | "photo" | "camera") {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(undefined);
    try {
      let selected: Candidate[] = [];
      if (source === "document") {
        const result = await getDocumentAsync({
          type: [...attachmentMime.options],
          multiple: true,
          copyToCacheDirectory: true,
        });
        if (!result.canceled) selected = result.assets;
      } else {
        if (source === "camera" && !(await requestCameraPermissionsAsync()).granted) {
          setError(t("attachment.cameraPermission"));
          return;
        }
        const result = await (source === "camera"
          ? launchCameraAsync({ mediaTypes: ["images"] })
          : launchImageLibraryAsync({ mediaTypes: ["images"] }));
        if (!result.canceled) selected = await Promise.all(result.assets.map(photo));
      }
      const list = selected.map(localFile);
      const total =
        files.reduce((size, file) => size + file.sizeBytes, 0) +
        list.reduce((size, { file }) => size + file.size, 0);
      if (
        files.length + list.length > maxAttachmentCount ||
        total > maxRunAttachmentBytes ||
        list.some(({ file, mime }) => !mime.success || file.size < 1 || file.size > maxFileBytes)
      ) {
        setError(t("attachment.invalid"));
        return;
      }
      for (const { filename, mime, file } of list) {
        if (!mime.success) continue;
        const uploaded = await client.files.upload(workspaceId, filename, mime.data, file);
        setFiles((existing) => [...existing, uploaded]);
      }
    } catch (failure) {
      setError(actionErrorMessage(failure, locale));
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  return {
    files,
    pick,
    busy,
    error,
    clear: () => setFiles([]),
    remove: (id: string) => setFiles((list) => list.filter((file) => file.id !== id)),
  };
}

export function AttachmentPicker({
  selection,
  disabled,
}: {
  selection: ReturnType<typeof useAttachments>;
  disabled?: boolean;
}) {
  const t = useCopy();
  const locale = useLocale();
  return (
    <View style={styles.list}>
      <View style={styles.actions}>
        <Action
          kind="secondary"
          label={t("attachment.choose")}
          disabled={disabled || selection.busy}
          onPress={() => void selection.pick("document")}
        />
        <Action
          kind="secondary"
          label={t("attachment.photos")}
          disabled={disabled || selection.busy}
          onPress={() => void selection.pick("photo")}
        />
        <Action
          kind="secondary"
          label={t("attachment.camera")}
          disabled={disabled || selection.busy}
          onPress={() => void selection.pick("camera")}
        />
      </View>
      {selection.files.map((file) => (
        <Action
          key={file.id}
          kind="secondary"
          label={attachmentRemove({ name: file.filename }, { locale })}
          disabled={disabled || selection.busy}
          onPress={() => selection.remove(file.id)}
        />
      ))}
      {selection.busy && <Body tone="muted">{t("attachment.uploading")}</Body>}
      {selection.error && <Body tone="danger">{selection.error}</Body>}
    </View>
  );
}

export function AttachmentList({ ids }: { ids?: readonly string[] }) {
  if (!ids?.length) return null;
  return (
    <View style={styles.list}>
      {ids.map((id) => (
        <Attachment key={id} id={id} />
      ))}
    </View>
  );
}

export function Attachment({ id, entry }: { id: string; entry?: FileMetadata }) {
  const { client, workspaceId } = useSession();
  const t = useCopy();
  const locale = useLocale();
  const metadata = useQuery({
    queryKey: ["file", workspaceId, id],
    queryFn: ({ signal }) => client.files.metadata(id, signal),
    enabled: !entry,
  });
  const file = entry ?? metadata.data;
  const isImage = !!file?.mimeType.startsWith("image/");
  const image = useQuery({
    queryKey: ["file-image", workspaceId, id],
    queryFn: () => client.files.imageSource(id),
    enabled: isImage,
    gcTime: 0,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function open(file: FileMetadata) {
    setBusy(true);
    setError(false);
    const directory = new Directory(Paths.cache, "kipivo-files", id);
    try {
      directory.create({ idempotent: true, intermediates: true });
      const target = new File(directory, file.filename);
      const response = await client.files.download(id);
      target.write(new Uint8Array(await response.arrayBuffer()));
      await target.preview();
    } catch {
      setError(true);
    } finally {
      try {
        if (directory.exists) directory.delete();
      } finally {
        setBusy(false);
      }
    }
  }

  if (metadata.isError) return <Body tone="danger">{t("attachment.unavailable")}</Body>;
  if (!file) return null;
  return (
    <View style={styles.list}>
      {image.data && (
        <Image
          accessibilityLabel={file.filename}
          accessible
          source={{ ...image.data, cache: "reload" }}
          style={styles.image}
          resizeMode="contain"
        />
      )}
      <Action
        kind="secondary"
        label={attachmentOpen({ name: file.filename }, { locale })}
        disabled={busy}
        onPress={() => void open(file)}
      />
      <Body tone="muted">
        {attachmentFileInfo(
          { type: file.mimeType, size: Math.ceil(file.sizeBytes / 1024) },
          { locale },
        )}
      </Body>
      {error && <Body tone="danger">{t("attachment.unavailable")}</Body>}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 6 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  image: { width: 176, height: 132 },
});
