import { internalQuery, mutation, query, type ActionCtx, type MutationCtx } from "./_generated/server"
import { internal } from "./_generated/api"
import { ConvexError, v } from "convex/values"
import { aiUnlocked, ownerOf } from "./device"

// The AI features (piece analysis, outfit scores, size-chart reading, photo
// clean-up) run on the owner's Anthropic and Cloudflare accounts, so on a
// public site they're off unless a device is unlocked. That happens once, in
// SETTINGS, with the passcode set by:
//
//   npx convex env set AI_PASSCODE '<12 or more characters>'
//
// The passcode is only ever compared here, never stored; what's kept is which
// devices have unlocked. Everyone else gets the whole closet, without AI.
//
// Unlocking also hands anything without an owner (the closet as it was before
// each device got its own) to the device that unlocks.

// Long enough that guessing it by calling unlockAi over and over is hopeless.
const MIN_PASSCODE = 12

function configuredPasscode(): string | null {
  const passcode = process.env.AI_PASSCODE ?? ""
  return passcode.length >= MIN_PASSCODE ? passcode : null
}

// Compares every character whatever the input, so how long a wrong guess
// takes says nothing about how much of it was right.
function samePasscode(given: string, expected: string): boolean {
  let difference = given.length ^ expected.length
  for (let i = 0; i < expected.length; i++) {
    difference |= (given.charCodeAt(i) || 0) ^ expected.charCodeAt(i)
  }
  return difference === 0
}

export const aiStatus = query({
  args: { device: v.string() },
  returns: v.object({ unlocked: v.boolean(), configured: v.boolean() }),
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    return { unlocked: await aiUnlocked(ctx, owner), configured: configuredPasscode() !== null }
  },
})

export const unlockAi = mutation({
  args: { device: v.string(), passcode: v.string() },
  // How many documents of the closet from before moved to this device.
  returns: v.object({ moved: v.number() }),
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    const expected = configuredPasscode()
    if (!expected) {
      throw new ConvexError("AI isn't set up yet: set AI_PASSCODE in Convex, 12 characters or more")
    }
    if (!samePasscode(args.passcode, expected)) throw new ConvexError("That passcode isn't right")
    if (!(await aiUnlocked(ctx, owner))) {
      await ctx.db.insert("unlockedDevices", { owner, unlockedAt: Date.now() })
    }
    return { moved: await claimUnowned(ctx, owner) }
  },
})

// In batches, so a closet of any size moves over a few unlocks rather than
// overrunning one transaction. A real one moves in the first.
const CLAIM_BATCH = 2000

async function claimUnowned(ctx: MutationCtx, owner: string): Promise<number> {
  let moved = 0
  for (const table of ["items", "outfits", "sizeCharts"] as const) {
    const unowned = await ctx.db
      .query(table)
      .withIndex("by_owner", (q) => q.eq("owner", undefined))
      .take(CLAIM_BATCH)
    for (const doc of unowned) {
      await ctx.db.patch(table, doc._id, { owner })
      moved++
    }
  }

  // One row each per device. Where the device already has its own, the more
  // recent of the two is kept.
  const oldProfile = await ctx.db
    .query("bodyProfile")
    .withIndex("by_owner", (q) => q.eq("owner", undefined))
    .first()
  if (oldProfile) {
    const mine = await ctx.db.query("bodyProfile").withIndex("by_owner", (q) => q.eq("owner", owner)).first()
    if (!mine || oldProfile.updatedAt > mine.updatedAt) {
      if (mine) await ctx.db.delete("bodyProfile", mine._id)
      await ctx.db.patch("bodyProfile", oldProfile._id, { owner })
      moved++
    } else {
      await ctx.db.delete("bodyProfile", oldProfile._id)
    }
  }
  const oldStatus = await ctx.db
    .query("backupStatus")
    .withIndex("by_owner", (q) => q.eq("owner", undefined))
    .first()
  if (oldStatus) {
    const mine = await ctx.db.query("backupStatus").withIndex("by_owner", (q) => q.eq("owner", owner)).first()
    if (!mine) await ctx.db.patch("backupStatus", oldStatus._id, { owner })
    else {
      const lastExportedAt = Math.max(mine.lastExportedAt, oldStatus.lastExportedAt)
      await ctx.db.patch("backupStatus", mine._id, { lastExportedAt })
      await ctx.db.delete("backupStatus", oldStatus._id)
    }
  }
  return moved
}

export const isUnlocked = internalQuery({
  args: { device: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => await aiUnlocked(ctx, ownerOf(args.device)),
})

/** For actions: throws unless the calling device has unlocked AI. */
export async function requireAi(ctx: ActionCtx, device: string): Promise<void> {
  const unlocked: boolean = await ctx.runQuery(internal.ai.isUnlocked, { device })
  if (!unlocked) throw new ConvexError("AI isn't on for this device. Unlock it in SETTINGS.")
}
