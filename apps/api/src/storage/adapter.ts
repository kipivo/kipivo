import { S3Client, file, write, type BunFile } from "bun";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

export interface StorageAdapter {
  put(key: string, source: BunFile): Promise<void>;
  stream(key: string): ReadableStream<Uint8Array>;
  delete(key: string): Promise<void>;
}

function checkedKey(key: string) {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(key)) {
    throw new Error("Invalid storage key");
  }
  return key;
}

export function localFsStorage(directory: string): StorageAdapter {
  const pathFor = (key: string) => join(directory, checkedKey(key));
  return {
    async put(key, source) {
      await mkdir(directory, { mode: 0o700, recursive: true });
      if ((await write(pathFor(key), source)) !== source.size)
        throw new Error("Incomplete object write");
    },
    stream: (key) => file(pathFor(key)).stream(),
    delete: (key) => rm(pathFor(key), { force: true }),
  };
}

export function s3Storage(client: S3Client): StorageAdapter {
  const object = (key: string) => client.file(checkedKey(key));
  return {
    async put(key, source) {
      if ((await object(key).write(source)) !== source.size)
        throw new Error("Incomplete object write");
    },
    stream: (key) => object(key).stream(),
    delete: (key) => object(key).delete(),
  };
}
