import { internalMutation, query, type MutationCtx } from "./_generated/server"
import { ConvexError, v } from "convex/values"
import { ownerOf } from "./device"

// The AI features (piece analysis, outfit scores, size-chart reading, photo
// clean-up) are on for every device, and run on the owner's Anthropic and
// Cloudflare accounts. There used to be a passcode for them; what's left of
// that here is the way to bring back the closet from before each device had
// its own.

// For clients from before AI was on for everyone, which still ask. Every
// device has it now, so the answer is always yes. Safe to remove once no
// copy of the old site is open anywhere.
export const aiStatus = query({
  args: { device: v.string() },
  returns: v.object({ unlocked: v.boolean(), configured: v.boolean() }),
  handler: async (_ctx, args) => {
    ownerOf(args.device)
    return { unlocked: true, configured: true }
  },
})

// Hands the closet from before each device had its own (documents with no
// owner, hidden from everyone) to the device whose recovery code is given.
// Internal, so only someone with access to the deployment can run it, from
// the terminal:
//
//   npx convex run ai:claimOldCloset '{"code": "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"}'
//
// with the code from SETTINGS → RECOVERY CODE. Run it again until it says 0
// if the closet is big; each run moves up to CLAIM_BATCH of each table.
export const claimOldCloset = internalMutation({
  args: { code: v.string() },
  returns: v.object({ moved: v.number() }),
  handler: async (ctx, args) => {
    // Read the way SETTINGS reads a typed code (parseRecoveryCode in
    // contexts/device.ts): dashes and case don't matter, O is 0, I and L are 1.
    const key = args.code
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, "")
      .replace(/O/g, "0")
      .replace(/[IL]/g, "1")
    if (!/^[0-9A-HJKMNP-TV-Z]{25}$/.test(key)) {
      throw new ConvexError("That isn't a recovery code. Copy it from SETTINGS → RECOVERY CODE.")
    }
    return { moved: await claimUnowned(ctx, ownerOf(key)) }
  },
})

// In batches, so a closet of any size moves over a few runs rather than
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
