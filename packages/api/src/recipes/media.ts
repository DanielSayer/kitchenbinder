import { randomUUID } from "node:crypto";
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { db } from "@prep-sheet/db";
import {
  type RecipePhoto,
  recipePhotoWidths,
} from "@prep-sheet/db/recipe-photo";
import { recipe } from "@prep-sheet/db/schema/recipe";
import { env } from "@prep-sheet/env/server";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import sharp from "sharp";
import { ownedRecipe } from "../households/access";
import { fetchImage } from "./fetch-page";
import { localPhotos } from "./local-photos";

// The worker is memory capped; process one image at a time without caching.
sharp.cache(false);
sharp.concurrency(1);

const prefix = "recipes/";
// Objects younger than this may belong to a photo not yet attached.
const sweepGraceMs = 24 * 60 * 60 * 1000;
const photoFormats = new Set(["jpeg", "png", "webp", "gif", "heif"]);

type Bucket = { client: S3Client; bucket: string; publicUrl: string };
type Media = Bucket | ReturnType<typeof localPhotos>;
let media: Media | null | undefined;

export function mediaStorage(): Media | null {
  if (media !== undefined) return media;
  const {
    MEDIA_BUCKET: bucket,
    MEDIA_REGION: region,
    MEDIA_ACCESS_KEY_ID: accessKeyId,
    MEDIA_SECRET_ACCESS_KEY: secretAccessKey,
    MEDIA_PUBLIC_URL: publicUrl,
    MEDIA_ENDPOINT: endpoint,
  } = env;
  if (env.MEDIA_DIRECTORY) {
    if (bucket || !publicUrl)
      throw new Error(
        "Local photos require MEDIA_PUBLIC_URL and no MEDIA_BUCKET",
      );
    media = localPhotos(env.MEDIA_DIRECTORY, publicUrl);
    return media;
  }
  media =
    bucket && region && accessKeyId && secretAccessKey && publicUrl
      ? {
          client: new S3Client({
            region,
            endpoint,
            forcePathStyle: Boolean(endpoint),
            credentials: { accessKeyId, secretAccessKey },
          }),
          bucket,
          publicUrl: publicUrl.replace(/\/+$/, ""),
        }
      : null;
  return media;
}

// Re-encode untrusted bytes: first frame only, EXIF orientation applied,
// metadata (including GPS) dropped, never enlarged.
export async function processPhoto(input: Buffer) {
  const image = sharp(input, { limitInputPixels: 40_000_000 }).rotate();
  // Raster photos only: no SVG, PDF or other formats libvips can decode.
  const { format } = await image.metadata();
  if (!format || !photoFormats.has(format))
    throw new Error(`Unsupported photo format: ${format}`);
  const { dominant } = await image.clone().stats();
  const color = `#${[dominant.r, dominant.g, dominant.b]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
  const variants = [];
  for (const width of recipePhotoWidths) {
    const { data, info } = await image
      .clone()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer({ resolveWithObject: true });
    variants.push({ width, body: data, info });
  }
  const largest = variants.at(-1)?.info;
  if (!largest) throw new Error("No photo variants");
  return { variants, width: largest.width, height: largest.height, color };
}

const promptPhotoFormats = new Set(["jpeg", "png", "webp"]);

// Re-encode an uploaded photo before sending it to the model: same untrusted
// byte handling as above, at most 1600 px on the longest edge, JPEG.
export async function promptPhoto(input: Buffer) {
  const image = sharp(input, { limitInputPixels: 40_000_000 }).rotate();
  const { format } = await image.metadata();
  if (!format || !promptPhotoFormats.has(format))
    throw new Error(`Unsupported upload format: ${format}`);
  const data = await image
    .resize({
      width: 1600,
      height: 1600,
      fit: "inside",
      withoutEnlargement: true,
    })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82 })
    .toBuffer();
  return { mediaType: "image/jpeg", data };
}

async function storePhoto(
  storage: Media,
  recipeId: string,
  body: Buffer,
): Promise<RecipePhoto> {
  const photo = await processPhoto(body);
  const key = `${prefix}${recipeId}/${randomUUID()}`;
  for (const variant of photo.variants) {
    const object = `${key}-${variant.width}.webp`;
    if ("write" in storage) {
      await storage.write(object, variant.body);
      continue;
    }
    await storage.client.send(
      new PutObjectCommand({
        Bucket: storage.bucket,
        Key: object,
        Body: variant.body,
        ContentType: "image/webp",
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );
  }
  return {
    key,
    url: `${storage.publicUrl}/${key}`,
    width: photo.width,
    height: photo.height,
    color: photo.color,
  };
}

/** Copy a source image to the bucket and set it as the recipe's cover. */
export async function attachRecipePhoto(
  recipeId: string,
  imageUrl: string,
  referer?: string,
) {
  const storage = mediaStorage();
  if (!storage) return false;
  const { body } = await fetchImage(imageUrl, referer);
  const photo = await storePhoto(storage, recipeId, body);
  const updated = await db
    .update(recipe)
    .set({ photo })
    .where(and(eq(recipe.id, recipeId), isNull(recipe.photo)))
    .returning({ id: recipe.id });
  if (!updated.length) await deleteKeys(storage, photoObjects(photo.key));
  return updated.length > 0;
}

// One upload at a time per process keeps sharp's memory bounded on web.
let uploads: Promise<unknown> = Promise.resolve();

/**
 * Store an uploaded photo as the recipe's cover, replacing any existing one.
 * Owner only. Returns null when the recipe isn't the user's. Old objects are
 * left for the sweep, since copies of the recipe may share them.
 */
export async function replaceRecipePhoto(
  recipeId: string,
  userId: string,
  body: Buffer,
) {
  const storage = mediaStorage();
  if (!storage)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Photo uploads aren't available right now.",
    });
  const owned = and(eq(recipe.id, recipeId), ownedRecipe(userId));
  const [found] = await db.select({ id: recipe.id }).from(recipe).where(owned);
  if (!found) return null;
  const stored = uploads.then(() => storePhoto(storage, recipeId, body));
  uploads = stored.catch(() => {});
  const photo = await stored;
  const updated = await db
    .update(recipe)
    .set({ photo, updatedAt: new Date() })
    .where(owned)
    .returning({ id: recipe.id });
  if (!updated.length) {
    await deleteKeys(storage, photoObjects(photo.key));
    return null;
  }
  return photo;
}

function photoObjects(key: string) {
  return recipePhotoWidths.map((width) => `${key}-${width}.webp`);
}

async function deleteKeys(storage: Media, keys: string[]) {
  if ("remove" in storage) return storage.remove(keys);
  for (let start = 0; start < keys.length; start += 1000)
    await storage.client.send(
      new DeleteObjectsCommand({
        Bucket: storage.bucket,
        Delete: {
          Objects: keys.slice(start, start + 1000).map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );
}

/**
 * Delete photo objects no recipe references. Covers every deletion path
 * (expiry, account and household removal) without per-path hooks. Soft-deleted
 * recipes keep their photo until the row itself is gone.
 */
export async function sweepRecipeMedia(now = Date.now()) {
  const storage = mediaStorage();
  if (!storage) return { scanned: 0, deleted: 0 };
  let scanned = 0;
  let deleted = 0;
  const pages = "pages" in storage ? storage.pages() : bucketPages(storage);
  for await (const contents of pages) {
    const objects = contents.flatMap(({ Key, LastModified }) =>
      Key && LastModified && now - LastModified.getTime() > sweepGraceMs
        ? [{ object: Key, key: Key.replace(/-\d+\.webp$/, "") }]
        : [],
    );
    scanned += objects.length;
    const keys = [...new Set(objects.map(({ key }) => key))];
    if (!keys.length) continue;
    const photoKey = sql<string>`${recipe.photo}->>'key'`;
    const referenced = new Set(
      (
        await db
          .select({ key: photoKey })
          .from(recipe)
          .where(inArray(photoKey, keys))
      ).map(({ key }) => key),
    );
    const orphaned = objects
      .filter(({ key }) => !referenced.has(key))
      .map(({ object }) => object);
    await deleteKeys(storage, orphaned);
    deleted += orphaned.length;
  }
  return { scanned, deleted };
}

async function* bucketPages(storage: Bucket) {
  let token: string | undefined;
  do {
    const page = await storage.client.send(
      new ListObjectsV2Command({
        Bucket: storage.bucket,
        Prefix: prefix,
        ContinuationToken: token,
      }),
    );
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
    yield page.Contents ?? [];
  } while (token);
}
