import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";

const defaultDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data/ordering-media");

/** Local folder for logo/banner uploads. Override with ORDERING_MEDIA_DIR (Railway volume). */
export function orderingMediaDir() {
  const override = process.env.ORDERING_MEDIA_DIR?.trim();
  return override ? path.resolve(override) : defaultDir;
}

export async function ensureOrderingMediaDir() {
  const dir = orderingMediaDir();
  await mkdir(dir, { recursive: true });
  return dir;
}
