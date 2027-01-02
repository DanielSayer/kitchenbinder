// Mount this file in the release image. The runtime role never receives backup access.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { connect } from "/app/packages/db/scripts/migrate.mjs";

const db = connect(process.env.DATABASE_URL);
const mode = process.argv[2];
if (!["backup", "restore"].includes(mode))
  throw new Error("Expected backup or restore");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
try {
  await db.connect();
  if (mode === "backup") {
    await db.query(`
 CREATE SCHEMA IF NOT EXISTS cover_backup;
 REVOKE ALL ON SCHEMA cover_backup FROM PUBLIC;
 CREATE TABLE IF NOT EXISTS cover_backup.files(
   path text PRIMARY KEY, body bytea NOT NULL, sha text NOT NULL, unused_since timestamptz
 );
 GRANT USAGE ON SCHEMA cover_backup TO prep_sheet_backup;
 GRANT SELECT ON cover_backup.files TO prep_sheet_backup;
 `);
  }
  const { rows } = await db.query(
    "SELECT DISTINCT photo->>'key' AS key FROM public.recipe WHERE photo IS NOT NULL",
  );
  const paths = [];
  for (const { key } of rows) {
    if (!/^recipes\/[a-zA-Z0-9_-]+\/[a-f0-9-]{36}$/.test(key))
      throw new Error("Unexpected cover key");
    for (const width of [480, 1200]) {
      const path = `${key}-${width}.webp`;
      paths.push(path);
      const file = `/media/${path}`;
      if (mode === "backup") {
        const bytes = await readFile(file);
        if (bytes.toString("ascii", 8, 12) !== "WEBP")
          throw new Error("Invalid cover");
        const sha = hash(bytes);
        const existing = await db.query(
          "SELECT sha FROM cover_backup.files WHERE path=$1",
          [path],
        );
        if (existing.rowCount === 0)
          await db.query(
            "INSERT INTO cover_backup.files(path,body,sha) VALUES ($1,$2,$3)",
            [path, bytes, sha],
          );
        else if (existing.rows[0].sha !== sha)
          throw new Error("Immutable cover changed");
      } else {
        const {
          rows: [saved],
        } = await db.query(
          "SELECT body,sha FROM cover_backup.files WHERE path=$1",
          [path],
        );
        if (!saved || hash(saved.body) !== saved.sha)
          throw new Error("Missing or corrupt backup");
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, saved.body, { flag: "wx", flush: true });
      }
    }
  }
  if (mode === "backup") {
    await db.query(
      "UPDATE cover_backup.files SET unused_since=NULL WHERE unused_since IS NOT NULL AND path=ANY($1::text[])",
      [paths],
    );
    await db.query(
      "UPDATE cover_backup.files SET unused_since=now() WHERE unused_since IS NULL AND NOT (path=ANY($1::text[]))",
      [paths],
    );
    await db.query(
      "DELETE FROM cover_backup.files WHERE unused_since<now()-interval '30 days' AND NOT (path=ANY($1::text[]))",
      [paths],
    );
  }
  console.log(mode, paths.length, "cover files");
} finally {
  await db.end();
}
