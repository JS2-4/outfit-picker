import { mutation, query } from "./_generated/server"
import type { Id, TableNames } from "./_generated/dataModel"
import { paginationOptsValidator } from "convex/server"
import { ConvexError, v } from "convex/values"
import schema from "./schema"

// BACKUP in the ☰ menu, modelled on the finance app's: EXPORT saves the whole
// closet into one file on your device, IMPORT puts a backup's contents back
// in place of everything here now. This is the server half; the browser half,
// which builds and reads the file, is app/backup.ts.
//
// Which tables go into a backup, which of their fields hold photos, and which
// point at other documents are all read from schema.ts rather than listed
// here. A table or photo field added later is backed up and restored without
// anyone having to remember this file. A backup that quietly left something
// out would only be noticed when it was needed.

// Records when the last backup was made. Restoring a backup mustn't roll that
// back, so it isn't part of one.
const NOT_BACKED_UP = new Set(["backupStatus"])

// The parts of a Convex validator this file reads: enough to find every
// document id inside a document, however deeply it's nested.
type Shape = {
  kind: string
  isOptional: "optional" | "required"
  tableName?: string
  fields?: Record<string, Shape>
  element?: Shape
  key?: Shape
  value?: Shape
  members?: Shape[]
}

function shapeOf(table: string): Shape {
  return (schema.tables as unknown as Record<string, { validator: Shape }>)[table].validator
}

function holdsIds(shape: Shape): boolean {
  switch (shape.kind) {
    case "id":
      return true
    case "object":
      return Object.values(shape.fields ?? {}).some(holdsIds)
    case "array":
      return holdsIds(shape.element!)
    case "record":
      return holdsIds(shape.key!) || holdsIds(shape.value!)
    case "union":
      return (shape.members ?? []).some(holdsIds)
    default:
      return false
  }
}

// Ids in these two places can't be told apart from the values around them
// without guessing, so a schema that puts them there fails loudly, here,
// instead of producing a backup that restores wrong.
function checkSupported(table: string, shape: Shape, path = table) {
  switch (shape.kind) {
    case "object":
      for (const [name, field] of Object.entries(shape.fields ?? {})) {
        checkSupported(table, field, `${path}.${name}`)
      }
      return
    case "array":
      return checkSupported(table, shape.element!, `${path}[]`)
    case "record":
      if (holdsIds(shape.key!)) throw new Error(`Backup can't handle document ids as record keys (${path})`)
      return checkSupported(table, shape.value!, `${path}{}`)
    case "union":
      if (holdsIds(shape)) throw new Error(`Backup can't handle document ids inside a union (${path})`)
      return
  }
}

function targetsOf(shape: Shape, into: Set<string>) {
  if (shape.kind === "id") into.add(shape.tableName!)
  for (const field of Object.values(shape.fields ?? {})) targetsOf(field, into)
  if (shape.element) targetsOf(shape.element, into)
  if (shape.value) targetsOf(shape.value, into)
}

// Every table in a backup, ordered so that each comes after the tables it
// points at: an outfit can only be pointed at its pieces once they exist
// again.
function backupTables(): string[] {
  const tables = Object.keys(schema.tables).filter((table) => !NOT_BACKED_UP.has(table))
  const needs = new Map<string, Set<string>>()
  for (const table of tables) {
    checkSupported(table, shapeOf(table))
    const targets = new Set<string>()
    targetsOf(shapeOf(table), targets)
    targets.delete("_storage")
    for (const target of targets) {
      if (target === table || !tables.includes(target)) {
        throw new Error(`Backup can't restore ${table}'s links to ${target} yet`)
      }
    }
    needs.set(table, targets)
  }
  const ordered: string[] = []
  while (ordered.length < tables.length) {
    const next = tables.find(
      (table) => !ordered.includes(table) && [...needs.get(table)!].every((t) => ordered.includes(t))
    )
    if (!next) throw new Error("Backup can't order tables that point at each other")
    ordered.push(next)
  }
  return ordered
}

function backedUpTable(name: string): TableNames {
  if (!backupTables().includes(name)) throw new ConvexError(`"${name}" isn't a table that gets backed up`)
  return name as TableNames
}

const DROP = Symbol("drop")

class MissingLink extends Error {}

/**
 * Rebuilds `value` with every document id in it passed through `swap`. When
 * `swap` has nothing to put in an id's place, the id is left out where the
 * schema allows (an optional field, an array entry), and the whole document
 * is abandoned with MissingLink where it doesn't.
 */
function swapIds(
  value: unknown,
  shape: Shape,
  swap: (table: string, id: string) => string | undefined,
  canDrop: boolean,
  dropped: { count: number }
): unknown {
  if (!holdsIds(shape)) return value
  if (shape.kind === "id") {
    const next = typeof value === "string" ? swap(shape.tableName!, value) : undefined
    if (next !== undefined) return next
    if (!canDrop) throw new MissingLink()
    dropped.count++
    return DROP
  }
  if (shape.kind === "object" && value !== null && typeof value === "object" && !Array.isArray(value)) {
    const out: Record<string, unknown> = {}
    for (const [name, field] of Object.entries(value)) {
      const fieldShape = shape.fields?.[name]
      const next = fieldShape
        ? swapIds(field, fieldShape, swap, fieldShape.isOptional === "optional", dropped)
        : field
      if (next !== DROP) out[name] = next
    }
    return out
  }
  if (shape.kind === "array" && Array.isArray(value)) {
    return value
      .map((entry) => swapIds(entry, shape.element!, swap, true, dropped))
      .filter((entry) => entry !== DROP)
  }
  if (shape.kind === "record" && value !== null && typeof value === "object" && !Array.isArray(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      const next = swapIds(entry, shape.value!, swap, true, dropped)
      if (next !== DROP) out[key] = next
    }
    return out
  }
  // Not the shape the schema expects. Left alone: insert() rejects it with a
  // better message than anything here could give.
  return value
}

/** Adds the id of every stored file a document points at to `into`. */
function filesIn(table: string, doc: unknown, into: Set<string>) {
  swapIds(
    doc,
    shapeOf(table),
    (target, id) => {
      if (target === "_storage") into.add(id)
      return id
    },
    true,
    { count: 0 }
  )
}

// ---------------------------------------------------------------- export

export const backupInfo = query({
  args: {},
  returns: v.object({
    tables: v.array(v.string()),
    lastExportedAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx) => {
    const status = await ctx.db.query("backupStatus").first()
    return { tables: backupTables(), lastExportedAt: status?.lastExportedAt ?? null }
  },
})

/**
 * One page of one table, with a download link for every photo those
 * documents point at. EXPORT walks every table this way, so a closet of any
 * size is read in small transactions rather than one big one.
 */
export const exportPage = query({
  args: { table: v.string(), paginationOpts: paginationOptsValidator },
  returns: v.object({
    docs: v.array(v.any()),
    files: v.array(
      v.object({
        id: v.id("_storage"),
        url: v.string(),
        contentType: v.optional(v.string()),
        size: v.number(),
        sha256: v.string(),
      })
    ),
    // Pointed at, but no longer in storage.
    missingFiles: v.array(v.string()),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const table = backedUpTable(args.table)
    const page = await ctx.db.query(table).paginate(args.paginationOpts)
    const ids = new Set<string>()
    for (const doc of page.page) filesIn(table, doc, ids)
    const files = []
    const missingFiles = []
    for (const id of ids) {
      const meta = await ctx.db.system.get("_storage", id as Id<"_storage">)
      const url = meta ? await ctx.storage.getUrl(id as Id<"_storage">) : null
      if (!meta || !url) {
        missingFiles.push(id)
        continue
      }
      files.push({
        id: meta._id,
        url,
        size: meta.size,
        sha256: meta.sha256,
        ...(meta.contentType ? { contentType: meta.contentType } : {}),
      })
    }
    return {
      docs: page.page,
      files,
      missingFiles,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    }
  },
})

// Called once the file has been handed to you, so every device shows when
// the closet was last backed up.
export const recordExport = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const status = await ctx.db.query("backupStatus").first()
    if (status) await ctx.db.patch("backupStatus", status._id, { lastExportedAt: Date.now() })
    else await ctx.db.insert("backupStatus", { lastExportedAt: Date.now() })
    return null
  },
})

// ---------------------------------------------------------------- import

// Past this many rows a table is shown as "1000+". Only the restore summary
// uses these numbers, and only to compare against the backup's.
const COUNT_CAP = 1000

/** What's here now, for IMPORT's "replaces what's here now" summary. */
export const currentCounts = query({
  args: {},
  returns: v.array(
    v.object({ table: v.string(), count: v.number(), more: v.boolean(), photos: v.number() })
  ),
  handler: async (ctx) => {
    const counts = []
    for (const name of backupTables()) {
      const table = name as TableNames
      const docs = await ctx.db.query(table).take(COUNT_CAP + 1)
      const photos = new Set<string>()
      for (const doc of docs.slice(0, COUNT_CAP)) filesIn(table, doc, photos)
      counts.push({
        table,
        count: Math.min(docs.length, COUNT_CAP),
        more: docs.length > COUNT_CAP,
        photos: photos.size,
      })
    }
    return counts
  },
})

type BackupDoc = Record<string, unknown> & { _id: string; _creationTime: number }

function checkDoc(table: string, doc: unknown): BackupDoc {
  const d = doc as BackupDoc
  if (
    d === null ||
    typeof d !== "object" ||
    Array.isArray(d) ||
    typeof d._id !== "string" ||
    typeof d._creationTime !== "number"
  ) {
    throw new ConvexError(`This backup has a damaged entry in ${table}`)
  }
  return d
}

/**
 * Replaces every backed-up table with the documents in a backup, all in one
 * transaction: if anything here fails, nothing has changed. The browser
 * uploads the backup's photos first and passes `files`, saying which new
 * upload stands in for which of the backup's photos; ids between documents
 * are re-pointed the same way as the documents go in.
 *
 * Fields this version of the schema doesn't have are left out (an old backup
 * can carry fields that have since been removed). Anything that does go in is
 * checked against the schema by insert() as usual.
 */
export const restoreBackup = mutation({
  args: {
    tables: v.array(v.object({ table: v.string(), docs: v.array(v.any()) })),
    files: v.array(v.object({ from: v.string(), to: v.id("_storage") })),
  },
  returns: v.object({
    restored: v.array(v.object({ table: v.string(), count: v.number() })),
    // Documents left out because something they can't do without, like a
    // size chart's photo, wasn't in the backup.
    skipped: v.number(),
    // Links to things the backup didn't have, like an outfit's piece that
    // had been deleted before the backup was made. Left out.
    droppedLinks: v.number(),
  }),
  handler: async (ctx, args) => {
    const order = backupTables()
    const incoming = new Map<string, BackupDoc[]>()
    for (const { table, docs } of args.tables) {
      if (!order.includes(table)) {
        throw new ConvexError(`This backup has a "${table}" table, which this version of the app doesn't have`)
      }
      if (incoming.has(table)) throw new ConvexError(`This backup has the "${table}" table twice`)
      incoming.set(table, docs.map((doc) => checkDoc(table, doc)))
    }

    const uploads = new Map<string, Id<"_storage">>()
    for (const { from, to } of args.files) {
      if (!(await ctx.db.system.get("_storage", to))) {
        throw new ConvexError("A photo uploaded for this restore has gone missing")
      }
      uploads.set(from, to)
    }

    // Everything here now goes, along with its photos. The documents go
    // first so the backup's can take their place; the files go last, once
    // everything else has worked.
    const oldFiles = new Set<string>()
    for (const name of order) {
      const table = name as TableNames
      const current = []
      for await (const doc of ctx.db.query(table)) current.push(doc)
      for (const doc of current) {
        filesIn(table, doc, oldFiles)
        await ctx.db.delete(table, doc._id)
      }
    }

    const newIds = new Map<string, Map<string, string>>()
    const usedFiles = new Set<string>()
    const restored = []
    let skipped = 0
    let droppedLinks = 0
    for (const name of order) {
      const table = name as TableNames
      const shape = shapeOf(table)
      const known = shape.kind === "object" ? new Set(Object.keys(shape.fields ?? {})) : null
      const ids = new Map<string, string>()
      newIds.set(table, ids)
      // Oldest first, as they were made, so lists ordered by creation come
      // back in the same order.
      const docs = [...(incoming.get(table) ?? [])].sort((a, b) => a._creationTime - b._creationTime)
      for (const doc of docs) {
        const fields: Record<string, unknown> = {}
        for (const [field, value] of Object.entries(doc)) {
          if (field.startsWith("_")) continue
          if (known && !known.has(field)) continue
          fields[field] = value
        }
        const dropped = { count: 0 }
        const files: string[] = []
        let value: unknown
        try {
          value = swapIds(
            fields,
            shape,
            (target, id) => {
              const next = target === "_storage" ? uploads.get(id) : newIds.get(target)?.get(id)
              if (next !== undefined && target === "_storage") files.push(next)
              return next
            },
            false,
            dropped
          )
        } catch (error) {
          if (!(error instanceof MissingLink)) throw error
          skipped++
          continue
        }
        const id = await ctx.db.insert(table, value as never)
        ids.set(doc._id, id)
        droppedLinks += dropped.count
        for (const file of files) usedFiles.add(file)
      }
      restored.push({ table: name, count: ids.size })
    }

    // The old photos, and any upload nothing ended up pointing at.
    for (const id of new Set([...oldFiles, ...uploads.values()])) {
      if (usedFiles.has(id)) continue
      if (await ctx.db.system.get("_storage", id as Id<"_storage">)) {
        await ctx.storage.delete(id as Id<"_storage">)
      }
    }
    return { restored, skipped, droppedLinks }
  },
})

/**
 * Deletes photos uploaded for a restore that then failed. Only ever deletes
 * files that nothing points at, so a wrong id can't take a photo that's in
 * use.
 */
export const discardUploads = mutation({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const inUse = new Set<string>()
    for (const name of backupTables()) {
      const table = name as TableNames
      for await (const doc of ctx.db.query(table)) filesIn(table, doc, inUse)
    }
    let deleted = 0
    for (const id of new Set(args.storageIds)) {
      if (inUse.has(id)) continue
      if (await ctx.db.system.get("_storage", id)) {
        await ctx.storage.delete(id)
        deleted++
      }
    }
    return deleted
  },
})
