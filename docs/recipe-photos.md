# Recipe photos

Imported recipes get a cover photo copied from the source page. Recipes without
one (pasted text, generated recipes, photo imports, pages without photos) keep
the tinted placeholder cover. Owners can also upload replacement covers. Photos uploaded for a photo import are only AI input; see
[Photo imports](#photo-imports).

## How a photo is chosen

1. Candidates are collected without AI: the Recipe JSON-LD `image`, then
   `og:image`/`twitter:image`, then up to eight large `<img>` elements in
   `article`/`main` for website imports.
   At most ten, http(s) only, no credentials, no SVG or `data:` URLs.
2. If the recipe metadata has an image, the first one is used. The AI is not asked.
3. Otherwise the remaining candidates (URL, alt text, source) are appended to the
   AI input and the model returns `imageIndex` or null.
4. Generated recipes never get a photo.

Candidates are kept on `recipe_import.image_candidates` only until generation
finishes. The chosen URL is kept in the checkpoint until the recipe is saved.

## Copying

After the recipe is saved, the worker:

- fetches the image with the page fetcher's protections: public addresses only,
  pinned DNS, at most three redirects, `image/*` only, 10 MB, 10 seconds. It sends
  the recipe page as `Referer`.
- re-encodes it with sharp: JPEG/PNG/WebP/GIF/HEIF only, 40 MP limit, first frame
  only, EXIF orientation applied, all metadata (including GPS) dropped.
- writes `recipes/<recipeId>/<uuid>-480.webp` and `-1200.webp` (never enlarged)
  with `Cache-Control: public, max-age=31536000, immutable`.
- stores `{ key, url, width, height, color }` in `recipe.photo`.

Photo failures are logged (`import_photo_failed`) and never fail the import.
`sharp` is only loaded by the worker. The web server bundle must not import
`packages/api/src/recipes/media.ts` eagerly.

Copies of a recipe share the original's objects. Edits never change the photo.

## Cleanup

The worker sweeps the bucket every six hours and deletes objects older than a day
whose key no `recipe.photo` references. This covers every way a recipe row is
removed (account deletion, household deletion, expired soft deletes). Soft-deleted
recipes keep their photo until the row is gone.

## Photo imports

Users can import 1–5 recipes from up to five photos (cookbook pages, cards,
screenshots, handwriting), with an optional note. Extraction only: a photo of a
dish without a written recipe fails the import.

1. The browser decodes each photo with EXIF orientation, scales the longest edge
   to 1600 px and re-encodes JPEG (quality 0.82, lower until at most 1.5 MiB).
   Formats the browser can't decode (e.g. HEIC outside Safari) are rejected
   with a message. Photos are held in tab memory only; the sessionStorage queue
   keeps `photoCount`. A reload before admission asks the user to add them again.
2. `POST /api/recipes/imports/photos` (multipart: `request` JSON plus `photo`
   files) requires a session and a same-origin `Origin`, allows 10 requests per
   minute per account per process, and an 8 MiB body. It checks the count, size
   and JPEG/PNG/WebP magic bytes, then admits like `recipes.create`. The
   fingerprint includes each photo's SHA-256: an identical retry is idempotent,
   different photos under the same ID conflict.
3. Photos are stored in `recipe_import_photo` (bytea) only while the import is
   queued or being fetched. The worker re-encodes them with sharp (JPEG/PNG/WebP,
   40 MP limit, first frame, EXIF orientation applied, metadata dropped, at most
   1600 px, JPEG 82) before reserving AI spend, so an unreadable photo fails with
   usage released. They are sent as image parts with `sourceKind: "photo"`.
4. Rows are deleted at checkpoint, in `failImport`, by the interrupted-processing
   sweep and on discard. Each worker tick also deletes photos of any import no
   longer queued, fetching or processing. Account deletion cascades.

Uploaded photos are never stored in the bucket or as `recipe.photo`.

## NUC storage and recovery

For the web and worker set `MEDIA_SOURCE=/srv/kitchenbinder-media`,
`MEDIA_DIRECTORY=/app/tmp/photos` and `MEDIA_PUBLIC_URL=https://media.kitchenbinder.app`.
Leave all bucket settings empty. Create the source owned by UID 1000 before
recreating containers. Both mounts must see the same files. Review and install
the updated Compose file on the host before enabling a release that changes it.

Install `deploy/nuc-media.conf` in nginx conf.d and route the media hostname
through cloudflared to `http://127.0.0.1:8081`. Check the SHA-256 of both
variants for every cover before switching DNS. Keep the public URL unchanged.
During a move freeze uploads and imports for the final sync, and keep the old
storage until the new public reads, writes and backup restore all pass.

Install `deploy/nuc-media-backup.mjs` in /opt/prep-sheet/deploy and the
`prep-sheet-media` service and timer in /etc/systemd/system. Enable the timer
and check its journal. It copies referenced covers hourly into the separate
Neon schema `cover_backup`, retaining unreferenced files for 30 days. A missing
or changed file fails the job. This protects against losing the NUC disk.
Database loss still needs independent database backups.

Restore the currently referenced covers into an empty directory as root
on a host with the release image and migration credential. Verify the files
before replacing the serving directory.

```sh
dir=$(mktemp -d)
chown 1000:1000 "$dir"
image=$(docker inspect --format '{{.Image}}' deploy-web-1)
docker run --rm --env-file /etc/prep-sheet/migrate.env -v "$dir:/media" \
  -v /opt/prep-sheet/deploy/nuc-media-backup.mjs:/backup.mjs:ro \
  "$image" node /backup.mjs restore
```

## Optional Lightsail setup

1. Create a Lightsail bucket in the host's region. Set **Access permissions** to
   *Public (read-only)* for all objects.
2. Create a bucket access key. Put the key ID and secret in
   `MEDIA_ACCESS_KEY_ID` and `MEDIA_SECRET_ACCESS_KEY`.
3. Create a Lightsail distribution with the bucket as origin, using the
   *Cache everything* preset (objects are immutable).
4. Add a custom domain to the distribution, e.g. `media.kitchenbinder.app`:
   create the Lightsail certificate, add its validation CNAME in Cloudflare
   (DNS only), then add a DNS-only CNAME from `media` to the distribution
   hostname.
5. Set in `/etc/prep-sheet/runtime.env`:

   ```sh
   MEDIA_BUCKET=<bucket name>
   MEDIA_REGION=<bucket region, e.g. ap-southeast-2>
   MEDIA_ACCESS_KEY_ID=<key id>
   MEDIA_SECRET_ACCESS_KEY='<secret>'
   MEDIA_PUBLIC_URL=https://media.kitchenbinder.app
   ```

   Without the custom domain, `MEDIA_PUBLIC_URL` can be the distribution's default
   `https://<id>.cloudfront.net` hostname, or the bucket URL with no CDN.

6. Run `pnpm db:migrate` (0009 adds `recipe.photo`) before deploying the release.

If any of the five values is blank, photo copying and the sweep are skipped.
`MEDIA_PUBLIC_URL` is baked into stored photo URLs. Changing it later needs a
`recipe.photo` URL rewrite.

## Local development

Leave the `MEDIA_*` values blank, or point them at MinIO with
`MEDIA_ENDPOINT=http://localhost:9000` (path-style requests are used when an
endpoint is set).
