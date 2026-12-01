"use client"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useConvex } from "convex/react"
import { ConvexError } from "convex/values"
import { api } from "@/convex/_generated/api"
import type { Id } from "@/convex/_generated/dataModel"
import { useDevice } from "@/contexts/device"
import {
  ago,
  backupDate,
  BackupError,
  createBackup,
  describeCounts,
  openBackup,
  restoreBackup,
  type BackupCounts,
  type ExportPage,
  type ExportProgress,
  type OpenedBackup,
  type RestoreProgress,
  type RestoreResult,
} from "@/app/backup"

const button =
  "flex-1 border border-black/10 py-2 text-[10px] tracking-widest text-black/70 transition-colors hover:border-black/30 hover:text-black disabled:pointer-events-none disabled:opacity-40 dark:border-white/10 dark:text-white/70 dark:hover:border-white/30 dark:hover:text-white"

const filledButton =
  "flex-1 bg-black py-2 text-[10px] tracking-widest text-white disabled:pointer-events-none disabled:opacity-40 dark:bg-neutral-200 dark:text-black"

function exportStatus(progress: ExportProgress): string {
  if (progress.step === "reading") return "READING YOUR CLOSET…"
  if (progress.step === "photos") return `SAVING PHOTOS · ${progress.done} OF ${progress.total}`
  return "PACKING…"
}

function restoreStatus(progress: RestoreProgress): string {
  if (progress.step === "uploading") return `UPLOADING PHOTOS · ${progress.done} OF ${progress.total}`
  return "RESTORING…"
}

function restoredText(result: RestoreResult): string {
  const count = (table: string) => result.restored.find((r) => r.table === table)?.count ?? 0
  const pieces = count("items")
  const outfits = count("outfits")
  const text = `RESTORED · ${pieces} ${pieces === 1 ? "PIECE" : "PIECES"} · ${outfits} ${outfits === 1 ? "OUTFIT" : "OUTFITS"}`
  return result.skipped ? `${text} · ${result.skipped} LEFT OUT (MISSING PHOTOS)` : text
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof BackupError) return error.message
  if (error instanceof ConvexError && typeof error.data === "string") return error.data.toUpperCase()
  const message = error instanceof Error ? error.message : ""
  if (/could not find public function/i.test(message)) return "BACKUP ISN'T SET UP ON THE SERVER YET"
  return fallback
}

function sizeText(bytes: number): string {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

// Phones get the share sheet, where "Save to Files" puts the backup somewhere
// you can find it; a plain download from an app added to the home screen can
// end up nowhere. Everywhere else it downloads like any file. Returns false
// if the share sheet was dismissed without saving.
async function saveFile(file: File): Promise<boolean> {
  const touch = window.matchMedia?.("(pointer: coarse)").matches
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return true
    } catch (error) {
      if ((error as Error).name === "AbortError") return false
      // Sharing isn't allowed here after all: download it instead.
    }
  }
  const url = URL.createObjectURL(file)
  const link = document.createElement("a")
  link.href = url
  link.download = file.name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return true
}

/**
 * BACKUP in the ☰ menu, like the finance app's. EXPORT gathers everything,
 * photos included, into one .zip, then SAVE hands it over. That's a second
 * tap because gathering takes a moment, and phones only let a page save a
 * file straight after a tap. IMPORT replaces everything with a backup's
 * contents, after a summary and a confirm tick. See app/backup.ts.
 */
export function BackupControls({ open }: { open: boolean }) {
  const convex = useConvex()
  // The backup is of this device's closet (convex/backup.ts).
  const device = useDevice()
  const fileRef = useRef<HTMLInputElement>(null)
  // undefined until the server has answered.
  const [lastExportedAt, setLastExportedAt] = useState<number | null | undefined>(undefined)
  const [work, setWork] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)
  const [ready, setReady] = useState<{ file: File; counts: BackupCounts } | null>(null)
  const [pending, setPending] = useState<{ backup: OpenedBackup; current: BackupCounts | null } | null>(null)
  const [confirmed, setConfirmed] = useState(false)

  // Asked each time the menu opens rather than kept live, so a page that
  // never opens the menu never asks.
  useEffect(() => {
    if (!open || !device) return
    let current = true
    convex.query(api.backup.backupInfo, { device }).then(
      (info) => {
        if (current) setLastExportedAt(info.lastExportedAt)
      },
      () => {
        if (current) setNote({ text: "BACKUP ISN'T SET UP ON THE SERVER YET", error: true })
      }
    )
    return () => {
      current = false
    }
  }, [open, convex, device])

  // ESC closes the restore summary before it reaches the menu's own handler,
  // which would otherwise close the menu underneath and leave this open.
  useEffect(() => {
    if (!pending) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      e.stopPropagation()
      if (!work) setPending(null)
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [pending, work])

  // "BACKUP SAVED" and "RESTORED" give way to the last-backed-up line after a
  // moment. Errors stay until the next try.
  useEffect(() => {
    if (!note || note.error) return
    const timer = setTimeout(() => setNote(null), 4000)
    return () => clearTimeout(timer)
  }, [note])

  const busy = work !== null || device === null

  async function exportNow() {
    if (!device) return
    setNote(null)
    setReady(null)
    setWork(exportStatus({ step: "reading" }))
    try {
      const result = await createBackup(
        {
          tables: async () => (await convex.query(api.backup.backupInfo, { device })).tables,
          page: async (table, cursor) =>
            (await convex.query(api.backup.exportPage, {
              device,
              table,
              paginationOpts: { numItems: 100, cursor },
            })) as ExportPage,
          download: async (url) => {
            const response = await fetch(url)
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return await response.blob()
          },
        },
        (progress) => setWork(exportStatus(progress))
      )
      setReady(result)
    } catch (error) {
      setNote({ text: errorText(error, "EXPORT FAILED. TRY AGAIN"), error: true })
    }
    setWork(null)
  }

  async function saveNow() {
    if (!ready || !device) return
    const saved = await saveFile(ready.file)
    if (!saved) return
    setReady(null)
    setNote({ text: "BACKUP SAVED", error: false })
    try {
      await convex.mutation(api.backup.recordExport, { device })
      setLastExportedAt(Date.now())
    } catch {
      // The file is saved either way; only the date line is behind.
    }
  }

  async function pick(file: File | undefined) {
    if (fileRef.current) fileRef.current.value = "" // so the same file can be picked again
    if (!file || !device) return
    setNote(null)
    setWork("CHECKING BACKUP…")
    try {
      const backup = await openBackup(file, ({ done, total }) =>
        setWork(`CHECKING BACKUP · ${done} OF ${total}`)
      )
      let current: BackupCounts | null = null
      try {
        const counts = await convex.query(api.backup.currentCounts, { device })
        const of = (table: string) => counts.find((c) => c.table === table)
        current = {
          pieces: of("items")?.count ?? 0,
          outfits: of("outfits")?.count ?? 0,
          sizeCharts: of("sizeCharts")?.count ?? 0,
          measurements: (of("bodyProfile")?.count ?? 0) > 0,
          photos: counts.reduce((total, c) => total + c.photos, 0),
          atLeast: counts.some((c) => c.more),
        }
      } catch {
        // The summary just goes without the current numbers.
      }
      setConfirmed(false)
      setPending({ backup, current })
    } catch (error) {
      setNote({ text: errorText(error, "COULDN'T READ THAT FILE"), error: true })
    }
    setWork(null)
  }

  async function restoreNow() {
    if (!pending || !confirmed || busy || !device) return
    setNote(null)
    setWork(restoreStatus({ step: "uploading", done: 0, total: pending.backup.photos.size }))
    try {
      const result = await restoreBackup(
        pending.backup,
        {
          upload: async (photo) => {
            const uploadUrl = await convex.mutation(api.items.generateUploadUrl, { device })
            const response = await fetch(uploadUrl, {
              method: "POST",
              headers: { "Content-Type": photo.type || "application/octet-stream" },
              body: photo,
            })
            if (!response.ok) throw new Error(`Upload failed (HTTP ${response.status})`)
            const { storageId } = await response.json()
            return storageId as string
          },
          restore: (args) =>
            convex.mutation(api.backup.restoreBackup, {
              device,
              tables: args.tables,
              files: args.files.map(({ from, to }) => ({ from, to: to as Id<"_storage"> })),
            }),
          discard: (storageIds) =>
            convex.mutation(api.backup.discardUploads, {
              device,
              storageIds: storageIds as Id<"_storage">[],
            }),
        },
        (progress) => setWork(restoreStatus(progress))
      )
      setPending(null)
      setNote({ text: restoredText(result), error: false })
    } catch (error) {
      setNote({ text: errorText(error, "RESTORE FAILED. NOTHING WAS CHANGED"), error: true })
    }
    setWork(null)
  }

  const status = work
    ? { text: work, error: false }
    : note ??
      (ready
        ? { text: `BACKUP READY · ${sizeText(ready.file.size)}`, error: false }
        : lastExportedAt === undefined
          ? null
          : lastExportedAt === null
            ? { text: "NEVER BACKED UP", error: true }
            : { text: `LAST BACKED UP ${ago(lastExportedAt)}`, error: false })

  return (
    <div>
      <p className="text-sm tracking-widest text-black/70 dark:text-white/70">BACKUP</p>
      <p
        aria-live="polite"
        className={`mt-1 min-h-4 text-[10px] leading-4 tracking-widest ${
          status?.error ? "text-red-500" : "text-black/40 dark:text-white/40"
        }`}
      >
        {status?.text}
      </p>
      <div className="mt-3 flex gap-2">
        {ready ? (
          <button type="button" onClick={saveNow} disabled={busy} className={filledButton}>
            SAVE
          </button>
        ) : (
          <button type="button" onClick={exportNow} disabled={busy} className={button}>
            EXPORT
          </button>
        )}
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className={button}>
          IMPORT
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        className="hidden"
        onChange={(e) => pick(e.target.files?.[0])}
      />

      {pending &&
        createPortal(
          <div
            onClick={() => !busy && setPending(null)}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/20 p-4"
          >
            <form
              role="dialog"
              aria-modal="true"
              aria-labelledby="restore-backup-title"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => {
                e.preventDefault()
                restoreNow()
              }}
              className="flex w-[360px] max-w-full flex-col gap-5 bg-white p-8 shadow-lg dark:bg-neutral-900"
            >
              <div className="flex items-center justify-between">
                <h2
                  id="restore-backup-title"
                  className="text-sm font-medium tracking-widest text-black dark:text-white"
                >
                  RESTORE BACKUP
                </h2>
                <button
                  type="button"
                  onClick={() => setPending(null)}
                  disabled={busy}
                  aria-label="Close"
                  className="text-2xl leading-none text-black disabled:opacity-40 dark:text-white"
                >
                  ×
                </button>
              </div>

              <div className="flex flex-col gap-3 text-[10px] leading-relaxed tracking-widest text-black dark:text-white">
                <div>
                  <p className="text-black/40 dark:text-white/40">
                    BACKUP FROM {backupDate(pending.backup.manifest.exportedAt)}
                  </p>
                  <p className="mt-0.5">{describeCounts(pending.backup.counts)}</p>
                </div>
                <div>
                  <p className="text-black/40 dark:text-white/40">REPLACES WHAT&apos;S HERE NOW</p>
                  <p className="mt-0.5">
                    {pending.current ? describeCounts(pending.current) : "EVERYTHING IN YOUR CLOSET"}
                  </p>
                </div>
              </div>

              <p className="text-[10px] leading-relaxed tracking-widest text-black/40 dark:text-white/40">
                TIP: EXPORT FIRST IF YOU MIGHT WANT TODAY&apos;S CLOSET BACK.
              </p>

              <label className="flex items-start gap-2 text-[10px] leading-relaxed tracking-widest text-black/70 dark:text-white/70">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="mt-0.5 accent-black dark:accent-white"
                />
                REPLACE ALL CURRENT DATA WITH THIS BACKUP
              </label>

              {(work || note?.error) && (
                <p
                  className={`text-[10px] tracking-widest ${
                    work ? "text-black/40 dark:text-white/40" : "text-red-500"
                  }`}
                >
                  {work ?? note?.text}
                </p>
              )}

              <div className="flex gap-2">
                <button type="submit" disabled={!confirmed || busy} className={filledButton}>
                  {busy ? "RESTORING…" : "RESTORE"}
                </button>
                <button type="button" onClick={() => setPending(null)} disabled={busy} className={button}>
                  CANCEL
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}
    </div>
  )
}

export default BackupControls
