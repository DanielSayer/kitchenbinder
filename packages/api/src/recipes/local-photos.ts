import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

const objectKey = /^recipes\/[a-zA-Z0-9_-]+\/[a-f0-9-]{36}-(480|1200)\.webp$/;

export function localPhotos(root: string, publicUrl: string) {
  if (!isAbsolute(root)) throw new Error("Absolute photo directory required");
  function pathFor(key: string) {
    if (!objectKey.test(key)) throw new Error("Invalid recipe photo key");
    return join(root, key);
  }
  return {
    publicUrl: publicUrl.replace(/\/+$/, ""),
    async write(key: string, body: Buffer) {
      const path = pathFor(key);
      await mkdir(dirname(path), { recursive: true });
      const temp = join(root, `.${randomUUID()}.tmp`);
      try {
        await writeFile(temp, body, { flag: "wx", mode: 0o644, flush: true });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
    },
    async remove(keys: string[]) {
      for (const path of keys.map(pathFor)) await rm(path, { force: true });
    },
    async *pages() {
      const recipes = join(root, "recipes");
      await mkdir(recipes, { recursive: true });
      let batch: { Key: string; LastModified: Date }[] = [];
      for (const dir of await readdir(recipes, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        for (const file of await readdir(join(recipes, dir.name), {
          withFileTypes: true,
        })) {
          const key = `recipes/${dir.name}/${file.name}`;
          if (!file.isFile() || !objectKey.test(key)) continue;
          const info = await stat(pathFor(key)).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code !== "ENOENT") throw error;
            },
          );
          if (info) batch.push({ Key: key, LastModified: info.mtime });
          if (batch.length === 1000) {
            yield batch;
            batch = [];
          }
        }
      }
      if (batch.length) yield batch;
    },
  };
}
