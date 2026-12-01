// BACKUP in the ☰ menu (components/BackupControls.tsx), modelled on the
// finance app's: EXPORT saves the whole closet into one file, and IMPORT
// replaces the whole closet with one, after a summary and a confirm tick.
//
// The finance app keeps everything on the device, so its backup is a single
// JSON file. Here everything lives in Convex, photos included, so a backup is
// a .zip:
//
//   backup.json   every document, as Convex stores it
//   photos/…      every photo those documents point at, exactly as stored
//
// It opens like any other .zip, so the photos are there to look at too. The
// server half, which decides what goes in and how a restore puts it back, is
// convex/backup.ts. Talking to Convex is passed in, so this file runs the
// same against the real thing and in tests.

import { DamagedZip, makeZip, NotAZip, readZip, type ZipInput } from "./zip"

export const BACKUP_APP = "wardrober"
export const BACKUP_VERSION = 1

/** A message meant for the person using the app, already in its words. */
export class BackupError extends Error {}

const NOT_A_BACKUP = "THAT FILE ISN'T A WARDROBER BACKUP"
const DAMAGED = "THIS BACKUP LOOKS DAMAGED"

type Doc = Record<string, unknown> & { _id: string; _creationTime: number }

export type BackupPhoto = { path: string; contentType?: string; size: number; sha256: string }

export type BackupManifest = {
  app: typeof BACKUP_APP
  version: typeof BACKUP_VERSION
  exportedAt: string
  /** Every document, by table, exactly as Convex returned it. */
  tables: Record<string, Doc[]>
  /** Every photo, by the storage id the documents use for it. */
  photos: Record<string, BackupPhoto>
  /** Photos the documents point at that were already gone from storage. */
  missingPhotos: string[]
}

export type BackupCounts = {
  pieces: number
  outfits: number
  sizeCharts: number
  measurements: boolean
  photos: number
  /** The numbers stopped counting at a cap, so there are at least this many. */
  atLeast?: boolean
}

export function countsOf(manifest: Pick<BackupManifest, "tables" | "photos">): BackupCounts {
  return {
    pieces: manifest.tables.items?.length ?? 0,
    outfits: manifest.tables.outfits?.length ?? 0,
    sizeCharts: manifest.tables.sizeCharts?.length ?? 0,
    measurements: (manifest.tables.bodyProfile?.length ?? 0) > 0,
    photos: Object.keys(manifest.photos).length,
  }
}

/** "48 PIECES · 12 OUTFITS · 1 SIZE CHART · MEASUREMENTS · 96 PHOTOS" */
export function describeCounts(counts: BackupCounts): string {
  const n = (count: number, one: string, many: string) =>
    `${count}${counts.atLeast ? "+" : ""} ${count === 1 ? one : many}`
  return [
    n(counts.pieces, "PIECE", "PIECES"),
    n(counts.outfits, "OUTFIT", "OUTFITS"),
    n(counts.sizeCharts, "SIZE CHART", "SIZE CHARTS"),
    ...(counts.measurements ? ["MEASUREMENTS"] : []),
    n(counts.photos, "PHOTO", "PHOTOS"),
  ].join(" · ")
}

/** "TODAY", "YESTERDAY", "5 DAYS AGO" */
export function ago(time: number, now = Date.now()): string {
  const startOf = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  const days = Math.round((startOf(now) - startOf(time)) / 86_400_000)
  return days <= 0 ? "TODAY" : days === 1 ? "YESTERDAY" : `${days} DAYS AGO`
}

/** A backup's date as MM/DD/YYYY, in the viewer's timezone. */
export const backupDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric" })

// Local date, not UTC, so a backup made late in the evening is named for the
// day it was made on.
function localDate(when: Date) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`
}

const IMAGE_TYPES: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/avif": ".avif",
}

// The type a restored photo is stored with. Only image types are passed on,
// so nothing in a backup file can come back as a page a browser would run.
function photoType(photo: BackupPhoto): string {
  if (photo.contentType && photo.contentType in IMAGE_TYPES) return photo.contentType
  const fromName = Object.entries(IMAGE_TYPES).find(([, ext]) => photo.path.endsWith(ext))
  return fromName ? fromName[0] : "application/octet-stream"
}

/**
 * Runs `task` over `items`, at most `limit` at once, keeping their order. On
 * the first failure no more are started, and the error is thrown only once
 * the ones already running have finished: whatever they did (an upload, say)
 * is done by then, so it can be undone.
 */
async function eachLimited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  let failure: { error: unknown } | null = null
  async function worker() {
    while (!failure && next < items.length) {
      const index = next++
      try {
        results[index] = await task(items[index])
      } catch (error) {
        failure ??= { error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (failure) throw (failure as { error: unknown }).error
  return results
}

// Convex keeps each file's SHA-256 as base64; hex is accepted too.
async function matchesSha256(blob: Blob, expected: string): Promise<boolean> {
  // Nothing to check against, or not on an https page: size is still checked.
  if (!expected || !globalThis.crypto?.subtle) return true
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")
  const base64 = btoa(String.fromCharCode(...digest))
  const normal = expected.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "")
  return expected.toLowerCase() === hex || normal === base64.replace(/=+$/, "")
}

// ---------------------------------------------------------------- export

export type ExportFile = { id: string; url: string; contentType?: string; size: number; sha256: string }

export type ExportPage = {
  docs: Doc[]
  files: ExportFile[]
  missingFiles: string[]
  isDone: boolean
  continueCursor: string
}

export type ExportSource = {
  tables(): Promise<string[]>
  page(table: string, cursor: string | null): Promise<ExportPage>
  download(url: string): Promise<Blob>
}

export type ExportProgress =
  | { step: "reading" }
  | { step: "photos"; done: number; total: number }
  | { step: "packing" }

async function downloadPhoto(source: ExportSource, file: ExportFile): Promise<Blob> {
  for (let attempt = 1; ; attempt++) {
    try {
      const blob = await source.download(file.url)
      if (blob.size === file.size && (await matchesSha256(blob, file.sha256))) return blob
    } catch {
      // a dropped connection; tried again below
    }
    if (attempt === 3) throw new BackupError("A PHOTO WOULDN'T DOWNLOAD. TRY AGAIN")
  }
}

/** Reads the whole closet and packs it into a backup file. */
export async function createBackup(
  source: ExportSource,
  onProgress: (progress: ExportProgress) => void = () => {}
): Promise<{ file: File; counts: BackupCounts }> {
  onProgress({ step: "reading" })
  const tables: Record<string, Doc[]> = {}
  const files = new Map<string, ExportFile>()
  const missing = new Set<string>()
  for (const table of await source.tables()) {
    const docs: Doc[] = []
    for (let cursor: string | null = null; ; ) {
      const page: ExportPage = await source.page(table, cursor)
      docs.push(...page.docs)
      for (const file of page.files) files.set(file.id, file)
      for (const id of page.missingFiles) missing.add(id)
      if (page.isDone) break
      cursor = page.continueCursor
    }
    tables[table] = docs
  }

  const list = [...files.values()]
  let done = 0
  onProgress({ step: "photos", done, total: list.length })
  const blobs = await eachLimited(list, 4, async (file) => {
    const blob = await downloadPhoto(source, file)
    onProgress({ step: "photos", done: ++done, total: list.length })
    return blob
  })

  onProgress({ step: "packing" })
  const photos: Record<string, BackupPhoto> = {}
  const entries: ZipInput[] = []
  list.forEach((file, i) => {
    const path = `photos/${file.id}${(file.contentType && IMAGE_TYPES[file.contentType]) || ""}`
    photos[file.id] = {
      path,
      size: file.size,
      sha256: file.sha256,
      ...(file.contentType ? { contentType: file.contentType } : {}),
    }
    entries.push({ name: path, data: blobs[i] })
  })
  const exportedAt = new Date()
  const manifest: BackupManifest = {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: exportedAt.toISOString(),
    tables,
    photos,
    missingPhotos: [...missing],
  }
  const zip = await makeZip(
    [
      {
        name: "backup.json",
        data: new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }),
      },
      ...entries,
    ],
    exportedAt
  )
  const file = new File([zip], `wardrober-backup-${localDate(exportedAt)}.zip`, {
    type: "application/zip",
  })
  return { file, counts: countsOf(manifest) }
}

// ---------------------------------------------------------------- import

export type OpenedBackup = {
  manifest: BackupManifest
  counts: BackupCounts
  /** Every photo, checked, by the storage id the backup's documents use. */
  photos: Map<string, Blob>
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

const PHOTO_PATH = /^photos\/[A-Za-z0-9_-]+(\.[a-z0-9]+)?$/

function checkManifest(data: unknown): BackupManifest {
  if (!isObject(data) || data.app !== BACKUP_APP) throw new BackupError(NOT_A_BACKUP)
  if (typeof data.version === "number" && data.version > BACKUP_VERSION) {
    throw new BackupError("THIS BACKUP IS FROM A NEWER VERSION OF THE APP")
  }
  const { version, exportedAt, tables, photos } = data
  const missingPhotos = data.missingPhotos ?? []
  if (
    version !== BACKUP_VERSION ||
    typeof exportedAt !== "string" ||
    Number.isNaN(Date.parse(exportedAt)) ||
    !isObject(tables) ||
    !isObject(photos) ||
    !Array.isArray(missingPhotos)
  ) {
    throw new BackupError(DAMAGED)
  }
  for (const docs of Object.values(tables)) {
    if (
      !Array.isArray(docs) ||
      !docs.every((d) => isObject(d) && typeof d._id === "string" && typeof d._creationTime === "number")
    ) {
      throw new BackupError(DAMAGED)
    }
  }
  for (const photo of Object.values(photos)) {
    if (
      !isObject(photo) ||
      typeof photo.path !== "string" ||
      !PHOTO_PATH.test(photo.path) ||
      typeof photo.size !== "number" ||
      typeof photo.sha256 !== "string" ||
      (photo.contentType !== undefined && typeof photo.contentType !== "string")
    ) {
      throw new BackupError(DAMAGED)
    }
  }
  return data as unknown as BackupManifest
}

/**
 * Opens a backup file and checks all of it, every photo included, before
 * anything is changed. Throws BackupError with the reason if it can't be used.
 */
export async function openBackup(
  file: Blob,
  onProgress: (progress: { done: number; total: number }) => void = () => {}
): Promise<OpenedBackup> {
  let entries
  try {
    entries = await readZip(file)
  } catch (error) {
    if (error instanceof NotAZip) throw new BackupError(NOT_A_BACKUP)
    if (error instanceof DamagedZip) throw new BackupError(DAMAGED)
    throw error
  }
  // backup.json is at the top of a backup. A backup that's been unzipped and
  // zipped up again has it one folder down, with the photos beside it.
  const manifestEntry =
    entries.get("backup.json") ??
    [...entries.values()].find((e) => /^[^/]+\/backup\.json$/.test(e.name) && !e.name.startsWith("__MACOSX/"))
  if (!manifestEntry) throw new BackupError(NOT_A_BACKUP)
  const folder = manifestEntry.name.slice(0, -"backup.json".length)

  let data: unknown
  try {
    data = JSON.parse(await (await manifestEntry.read()).text())
  } catch {
    throw new BackupError(DAMAGED)
  }
  const manifest = checkManifest(data)

  const photos = new Map<string, Blob>()
  const list = Object.entries(manifest.photos)
  let done = 0
  for (const [id, photo] of list) {
    const entry = entries.get(folder + photo.path)
    if (!entry || entry.size !== photo.size) throw new BackupError(DAMAGED)
    try {
      photos.set(id, await entry.read(photoType(photo)))
    } catch {
      throw new BackupError(DAMAGED)
    }
    onProgress({ done: ++done, total: list.length })
  }
  return { manifest, counts: countsOf(manifest), photos }
}

export type RestoreArgs = {
  tables: { table: string; docs: Doc[] }[]
  files: { from: string; to: string }[]
}

export type RestoreResult = {
  restored: { table: string; count: number }[]
  skipped: number
  droppedLinks: number
}

export type RestoreTarget = {
  upload(photo: Blob): Promise<string>
  restore(args: RestoreArgs): Promise<RestoreResult>
  discard(storageIds: string[]): Promise<unknown>
}

export type RestoreProgress = { step: "uploading"; done: number; total: number } | { step: "saving" }

// A restore is one Convex transaction, so that it either all happens or none
// of it does, and one call's arguments are capped: 16MB in all, 8192 entries
// to a list. A closet would have to be enormous to reach either; if one does,
// it's turned away here, before anything is uploaded.
const MAX_ARGS_BYTES = 15 * 1024 * 1024
const MAX_LIST = 8192

/**
 * Puts a backup in place of everything in the closet now. The photos are
 * uploaded first; then one Convex call swaps the whole closet over. If
 * anything fails, the closet is left as it was and the uploads are deleted.
 */
export async function restoreBackup(
  backup: OpenedBackup,
  target: RestoreTarget,
  onProgress: (progress: RestoreProgress) => void = () => {}
): Promise<RestoreResult> {
  const tables = Object.entries(backup.manifest.tables).map(([table, docs]) => ({ table, docs }))
  const tooBig =
    backup.photos.size > MAX_LIST ||
    tables.some((t) => t.docs.length > MAX_LIST) ||
    new TextEncoder().encode(JSON.stringify(tables)).length + backup.photos.size * 128 > MAX_ARGS_BYTES
  if (tooBig) throw new BackupError("THIS BACKUP IS TOO BIG TO RESTORE IN ONE GO")

  const files: RestoreArgs["files"] = []
  const uploads = [...backup.photos]
  let done = 0
  try {
    onProgress({ step: "uploading", done, total: uploads.length })
    await eachLimited(uploads, 3, async ([from, photo]) => {
      files.push({ from, to: await target.upload(photo) })
      onProgress({ step: "uploading", done: ++done, total: uploads.length })
    })
    onProgress({ step: "saving" })
    return await target.restore({ tables, files })
  } catch (error) {
    if (files.length) await target.discard(files.map((f) => f.to)).catch(() => {})
    throw error
  }
}
