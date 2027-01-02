import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { localPhotos } from "./local-photos";

it("shares both variants across processes, lists their ages and safely deletes them", async () => {
  const root = await mkdtemp(join(tmpdir(), "covers-"));
  try {
    const web = localPhotos(root, "https://media.test/");
    const worker = localPhotos(root, "https://media.test");
    const key = `recipes/${randomUUID()}/${randomUUID()}`;
    const keys = [480, 1200].map((width) => `${key}-${width}.webp`);
    const body = Buffer.from("fixture");
    for (const k of keys) await web.write(k, body);
    expect(web.publicUrl).toBe(worker.publicUrl);
    const list = async () => {
      const objects = [];
      for await (const batch of worker.pages()) objects.push(...batch);
      return objects;
    };
    expect((await list()).map((obj) => obj.Key).sort()).toEqual(
      [...keys].sort(),
    );
    for (const obj of await list()) {
      expect(obj.LastModified).toBeInstanceOf(Date);
      expect(await readFile(join(root, obj.Key))).toEqual(body);
    }
    await expect(worker.remove(["../outside"])).rejects.toThrow("Invalid");
    await expect(web.write("recipes/../bad.webp", body)).rejects.toThrow(
      "Invalid",
    );
    await worker.remove(keys);
    await worker.remove(keys);
    expect(await list()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
