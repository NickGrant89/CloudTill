import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db.js";
import { ensureOrderingMediaDir, orderingMediaDir } from "./orderingMediaPath.js";

type MediaKind = "logo" | "banner";

type StoredMedia = {
  kind: MediaKind;
  filename: string;
  mime: string;
  base64: string;
  updatedAt: string;
};

function mediaKey(kind: MediaKind) {
  return `ordering.media.${kind}`;
}

function mimeFromFilename(filename: string) {
  if (filename.endsWith(".png")) return "image/png";
  if (filename.endsWith(".webp")) return "image/webp";
  if (filename.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

async function fileExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Keep a durable copy in Postgres so Railway redeploys cannot wipe uploads with the container disk. */
export async function persistOrderingMediaBlob(
  storeId: string,
  kind: MediaKind,
  filename: string,
  bytes: Buffer
) {
  const payload: StoredMedia = {
    kind,
    filename,
    mime: mimeFromFilename(filename),
    base64: bytes.toString("base64"),
    updatedAt: new Date().toISOString(),
  };
  await prisma.setting.upsert({
    where: { storeId_key: { storeId, key: mediaKey(kind) } },
    create: { storeId, key: mediaKey(kind), value: JSON.stringify(payload) },
    update: { value: JSON.stringify(payload) },
  });
}

function parseStored(raw: string | null | undefined): StoredMedia | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredMedia>;
    if (!parsed.filename || !parsed.base64 || (parsed.kind !== "logo" && parsed.kind !== "banner")) {
      return null;
    }
    return {
      kind: parsed.kind,
      filename: parsed.filename,
      mime: parsed.mime || mimeFromFilename(parsed.filename),
      base64: parsed.base64,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

async function writeBlobToDisk(stored: StoredMedia) {
  const dir = await ensureOrderingMediaDir();
  const target = path.join(dir, path.basename(stored.filename));
  if (await fileExists(target)) return target;
  await writeFile(target, Buffer.from(stored.base64, "base64"));
  return target;
}

function filenameFromUrl(url: string | undefined, storeId: string, kind: MediaKind) {
  if (!url) return `${storeId}-${kind}.jpg`;
  const clean = url.split("?")[0] ?? url;
  const base = path.basename(clean);
  return base.startsWith(storeId) ? base : `${storeId}-${kind}.jpg`;
}

/**
 * After each boot:
 * 1) rewrite missing files from Postgres blobs
 * 2) if a logo/banner file exists but has no DB blob yet, copy it into Settings
 * so the next ephemeral redeploy can restore it.
 */
export async function restoreOrderingMediaFromDatabase() {
  const dir = await ensureOrderingMediaDir();
  const rows = await prisma.setting.findMany({
    where: { OR: [{ key: mediaKey("logo") }, { key: mediaKey("banner") }] },
    select: { storeId: true, key: true, value: true },
  });

  let restored = 0;
  for (const row of rows) {
    const stored = parseStored(row.value);
    if (!stored) continue;
    const target = path.join(dir, path.basename(stored.filename));
    if (!(await fileExists(target))) {
      await writeFile(target, Buffer.from(stored.base64, "base64"));
      restored += 1;
    }
  }

  const stores = await prisma.setting.findMany({
    where: { key: "ordering.settings" },
    select: { storeId: true, value: true },
  });

  let hydrated = 0;
  for (const store of stores) {
    let logoUrl = "";
    let bannerUrl = "";
    try {
      const parsed = JSON.parse(store.value) as { logoUrl?: string; bannerUrl?: string };
      logoUrl = parsed.logoUrl ?? "";
      bannerUrl = parsed.bannerUrl ?? "";
    } catch {
      continue;
    }

    for (const kind of ["logo", "banner"] as const) {
      const url = kind === "logo" ? logoUrl : bannerUrl;
      if (!url) continue;
      const existing = await prisma.setting.findUnique({
        where: { storeId_key: { storeId: store.storeId, key: mediaKey(kind) } },
        select: { id: true },
      });
      if (existing) continue;
      const filename = filenameFromUrl(url, store.storeId, kind);
      const filePath = path.join(dir, filename);
      if (!(await fileExists(filePath))) continue;
      const bytes = await readFile(filePath);
      await persistOrderingMediaBlob(store.storeId, kind, filename, bytes);
      hydrated += 1;
    }
  }

  if (restored || hydrated) {
    console.log(
      `ordering-media: restored ${restored} file(s) from database, hydrated ${hydrated} upload(s) into database (${orderingMediaDir()})`
    );
  }
}
