import { ConvexError } from "convex/values"
import type { QueryCtx } from "./_generated/server"

// There's no sign-in. Each browser makes up a long random key the first time
// it opens the app (contexts/DeviceContext.tsx), keeps it, and sends it with
// every call as `device`. Documents carry it as `owner`, and every function
// only reads or changes documents with the caller's own key, so each browser
// has a closet of its own and nobody can reach anyone else's.
//
// That makes the key a password in all but name. SETTINGS shows it as a
// RECOVERY CODE, so a browser whose data was cleared can be reconnected to
// its closet, or a second device can share the same one. It's 125 random
// bits, so it can't be guessed.

// Crockford base32: no I, L, O or U, so a code read off one screen and typed
// into another can't be mistaken.
const KEY_FORMAT = /^[0-9A-HJKMNP-TV-Z]{25}$/

/** The owner to read and write as. Throws for anything that isn't a key. */
export function ownerOf(device: string): string {
  if (!KEY_FORMAT.test(device)) {
    throw new ConvexError("This browser's key isn't valid. Reload the page and try again.")
  }
  return device
}

/** Whether `doc` exists and belongs to `owner`. Anything else reads as missing. */
export function owns<D extends { owner?: string }>(doc: D | null, owner: string): doc is D {
  return doc !== null && doc.owner === owner
}

/** Whether this owner has unlocked AI (convex/ai.ts). */
export async function aiUnlocked(ctx: QueryCtx, owner: string): Promise<boolean> {
  const row = await ctx.db
    .query("unlockedDevices")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .first()
  return row !== null
}

// How much a device without AI can keep. Generous for a real closet, and a
// ceiling on how much of the free Convex storage someone passing through can
// fill. Devices with AI unlocked (yours) have no limit.
export const LIMITS = { items: 300, sizeCharts: 30 } as const

const LIMIT_NAMES = { items: "pieces", sizeCharts: "size charts" } as const

/** Throws if a device without AI already has the most of `table` it can keep. */
export async function checkRoom(
  ctx: QueryCtx,
  table: keyof typeof LIMITS,
  owner: string,
  adding = 1
): Promise<void> {
  if (await aiUnlocked(ctx, owner)) return
  const limit = LIMITS[table]
  const existing = await ctx.db
    .query(table)
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .take(limit)
  if (existing.length + adding > limit) {
    throw new ConvexError(`This device can keep up to ${limit} ${LIMIT_NAMES[table]}`)
  }
}
