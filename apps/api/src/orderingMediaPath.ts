import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";

const bundledDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data/ordering-media");
/** Prefer a volume mount when present so uploads are not trapped on ephemeral container disk. */
const volumeDir = "/data/ordering-media";

/** Local folder for logo/banner uploads. Override with ORDERING_MEDIA_DIR (Railway volume). */
export function orderingMediaDir() {
  const override = process.env.ORDERING_MEDIA_DIR?.trim();
  if (override) return path.resolve(override);
  if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID) return volumeDir;
  return bundledDir;
}

export async function ensureOrderingMediaDir() {
  const dir = orderingMediaDir();
  await mkdir(dir, { recursive: true });
  return dir;
}
