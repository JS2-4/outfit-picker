import { query, mutation, internalMutation, type MutationCtx } from "./_generated/server"
import type { Id } from "./_generated/dataModel"
import { v } from "convex/values"
import { checkRoom, ownerOf, owns } from "./device"

// Deletes stored files, skipping repeats and anything already gone. A photo
// side can hold the same id in two fields (the one on show is also its
// original or its cleaned-up version), and deleting a file twice — or one
// that's missing — throws, which would take the whole mutation down with it.
async function deleteFiles(ctx: MutationCtx, ids: (Id<"_storage"> | undefined)[]) {
  const unique = [...new Set(ids.filter((id): id is Id<"_storage"> => id !== undefined))]
  for (const id of unique) {
    if (await ctx.db.system.get("_storage", id)) await ctx.storage.delete(id)
  }
}

// Which version of a cleaned-up photo is on show, or null when the side has
// never been cleaned up (so there's nothing to switch between).
function photoVersion(
  shown: Id<"_storage"> | undefined,
  enhanced: Id<"_storage"> | undefined
): "ORIGINAL" | "ENHANCED" | null {
  if (!enhanced) return null
  return shown === enhanced ? "ENHANCED" : "ORIGINAL"
}

export const generateUploadUrl = mutation({
  args: { device: v.string() },
  handler: async (ctx, args) => {
    ownerOf(args.device)
    return await ctx.storage.generateUploadUrl()
  },
})

export const getAllItems = query({
  args: { device: v.string() },
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    const items = await ctx.db
      .query("items")
      .withIndex("by_owner", (q) => q.eq("owner", owner))
      .order("asc")
      .collect()
    return await Promise.all(
      items.map(async (item) => ({
        ...item,
        frontImageUrl: item.frontImageId
          ? await ctx.storage.getUrl(item.frontImageId)
          : null,
      }))
    )
  },
})

// Flips the heart on a closet tile. Reads the current value rather than
// taking one from the client so two quick clicks can't race to the same
// state — whatever the document says at the moment the mutation runs is what
// gets inverted. An unset `favorite` reads as false, so the first press on
// any pre-existing item turns it on.
export const toggleFavorite = mutation({
  args: { device: v.string(), id: v.id("items") },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.id)
    if (!owns(item, ownerOf(args.device))) return
    await ctx.db.patch(args.id, { favorite: !item.favorite })
  },
})

export const getItem = query({
  args: { device: v.string(), id: v.id("items") },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.id)
    if (!owns(item, ownerOf(args.device))) return null

    return {
      ...item,
      frontImageUrl: item.frontImageId
        ? await ctx.storage.getUrl(item.frontImageId)
        : null,
      backImageUrl: item.backImageId
        ? await ctx.storage.getUrl(item.backImageId)
        : null,
      // The plain cut-outs behind any cleaned-up photos. The front one is what
      // analysis reads (convex/analyze.ts); both are what a re-clean starts
      // from, so a second clean-up never works on the first one's output.
      frontOriginalImageUrl: item.frontOriginalImageId
        ? await ctx.storage.getUrl(item.frontOriginalImageId)
        : null,
      backOriginalImageUrl: item.backOriginalImageId
        ? await ctx.storage.getUrl(item.backOriginalImageId)
        : null,
      frontPhotoVersion: photoVersion(item.frontImageId, item.frontEnhancedImageId),
      backPhotoVersion: photoVersion(item.backImageId, item.backEnhancedImageId),
    }
  },
})

export const createItem = mutation({
  args: {
    device: v.string(),
    category: v.string(),
    subcategory: v.optional(v.string()),
    code: v.string(),
    name: v.optional(v.string()),
    frontImageId: v.optional(v.id("_storage")),
    backImageId: v.optional(v.id("_storage")),
    // Set only for a side whose photo was cleaned up on the way in — see the
    // schema. frontImageId/backImageId is the one on show either way.
    frontOriginalImageId: v.optional(v.id("_storage")),
    frontEnhancedImageId: v.optional(v.id("_storage")),
    backOriginalImageId: v.optional(v.id("_storage")),
    backEnhancedImageId: v.optional(v.id("_storage")),
    materialHint: v.optional(v.string()),
    silhouetteHint: v.optional(v.string()),
    itemValue: v.optional(v.string()),
    // Left on AUTO in the form: analysis sorts the piece (see the schema).
    autoSort: v.optional(v.union(v.literal("CATEGORY"), v.literal("TYPE"))),
  },
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    await checkRoom(ctx, "items", owner)
    return await ctx.db.insert("items", {
      owner,
      category: args.category,
      subcategory: args.subcategory,
      autoSort: args.autoSort,
      code: args.code,
      name: args.name,
      frontImageId: args.frontImageId,
      backImageId: args.backImageId,
      frontOriginalImageId: args.frontOriginalImageId,
      frontEnhancedImageId: args.frontEnhancedImageId,
      backOriginalImageId: args.backOriginalImageId,
      backEnhancedImageId: args.backEnhancedImageId,
      materialHint: args.materialHint,
      silhouetteHint: args.silhouetteHint,
      itemValue: args.itemValue,
      // Starts every item at 0 — nothing increments this yet (see the
      // schema comment), but the grid's SORT BY → MOST WORN option and the
      // item detail page's TIMES WORN stat both read it, so it needs a
      // real starting value rather than staying unset.
      timesWorn: 0,
      createdAt: Date.now(),
    })
  },
})

// WRITE: update an existing item's editable fields from the item detail
// page's EDIT menu. Deliberately leaves `code` and `createdAt` untouched —
// switching category here does NOT renumber the item's code (e.g.
// "SH-03" stays "SH-03" even if you move it to PANTS). If a new photo was
// uploaded, the old stored file is deleted so it doesn't linger as an
// orphaned blob in Convex storage. `colors` is the ordered (most-to-least
// prominent) multi-color selection from the edit menu; its first entry is
// also mirrored into the legacy `primaryColor` field for anything else that
// might still read it.
export const updateItem = mutation({
  args: {
    device: v.string(),
    id: v.id("items"),
    category: v.string(),
    subcategory: v.optional(v.string()),
    name: v.optional(v.string()),
    colors: v.optional(v.array(v.object({ hex: v.string(), name: v.string() }))),
    colorShade: v.optional(v.string()),
    frontImageId: v.optional(v.id("_storage")),
    backImageId: v.optional(v.id("_storage")),
    // Only meaningful alongside a NEW frontImageId/backImageId: the original
    // and cleaned-up versions of that new photo, when it was cleaned up.
    frontOriginalImageId: v.optional(v.id("_storage")),
    frontEnhancedImageId: v.optional(v.id("_storage")),
    backOriginalImageId: v.optional(v.id("_storage")),
    backEnhancedImageId: v.optional(v.id("_storage")),
    materialHint: v.optional(v.string()),
    silhouetteHint: v.optional(v.string()),
    itemValue: v.optional(v.string()),
    // Manual override for the AI's footwear left/right orientation guess
    // (see needsFlip in convex/analyze.ts / schema.ts). AI orientation
    // detection is inherently probabilistic and will occasionally get a
    // boot or slide backwards even with a carefully-worded prompt — this
    // lets you just fix it by hand from the EDIT menu instead of hoping a
    // re-analyze happens to guess right. Only ever sent for SHOES items
    // (see app/item/[id]/page.tsx) and left optional/undefined for every
    // other category, same convention as saveAnalysis below — omitting it
    // here leaves whatever's already stored untouched rather than wiping
    // it to false.
    needsFlip: v.optional(v.boolean()),
    // Hand-written note pyramid from the EDIT menu, for fragrances. Exists
    // because the pyramid is a factual claim the AI can get wrong or honestly
    // decline (see FRAGRANCE_GUIDANCE in convex/analyze.ts), and there needs
    // to be a way to just put the right answer in.
    //
    // Same null-vs-undefined convention as saveAnalysis: null clears the
    // stored notes (you emptied the fields), undefined leaves them alone (a
    // non-fragrance edit, which never sends this at all). Note that a manual
    // edit here IS overwritten by a later re-analysis — unlike `name`, which
    // analysis deliberately never touches once set — so correcting notes by
    // hand and then re-analyzing will lose the correction.
    fragranceNotes: v.optional(
      v.union(
        v.null(),
        v.object({
          top: v.array(v.string()),
          middle: v.array(v.string()),
          base: v.array(v.string()),
        })
      )
    ),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.get(args.id)
    if (!owns(existing, ownerOf(args.device))) return

    // A replaced photo takes every version of the old one with it — the one
    // on show, and its original and cleaned-up versions if it had them — so
    // nothing is left orphaned in storage. A side that wasn't replaced is
    // left exactly as it was, including which version is on show.
    const newFront = args.frontImageId && args.frontImageId !== existing.frontImageId
    const newBack = args.backImageId && args.backImageId !== existing.backImageId
    if (newFront) {
      await deleteFiles(ctx, [
        existing.frontImageId,
        existing.frontOriginalImageId,
        existing.frontEnhancedImageId,
      ])
    }
    if (newBack) {
      await deleteFiles(ctx, [
        existing.backImageId,
        existing.backOriginalImageId,
        existing.backEnhancedImageId,
      ])
    }

    await ctx.db.patch(args.id, {
      category: args.category,
      subcategory: args.subcategory,
      name: args.name,
      colors: args.colors,
      colorShade: args.colorShade,
      primaryColor: args.colors && args.colors.length > 0 ? args.colors[0] : undefined,
      frontImageId: args.frontImageId ?? existing.frontImageId,
      backImageId: args.backImageId ?? existing.backImageId,
      // Explicitly undefined when the new photo wasn't cleaned up, which
      // removes the old photo's version fields rather than leaving them
      // pointing at files that were just deleted.
      ...(newFront
        ? {
            frontOriginalImageId: args.frontOriginalImageId,
            frontEnhancedImageId: args.frontEnhancedImageId,
          }
        : {}),
      ...(newBack
        ? {
            backOriginalImageId: args.backOriginalImageId,
            backEnhancedImageId: args.backEnhancedImageId,
          }
        : {}),
      materialHint: args.materialHint,
      silhouetteHint: args.silhouetteHint,
      itemValue: args.itemValue,
      ...(args.needsFlip !== undefined ? { needsFlip: args.needsFlip } : {}),
      ...(args.fragranceNotes !== undefined
        ? { fragranceNotes: args.fragranceNotes ?? undefined }
        : {}),
    })
  },
})

// WRITE: delete an item and its uploaded photos
export const deleteItem = mutation({
  args: { device: v.string(), id: v.id("items") },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.id)
    if (!owns(item, ownerOf(args.device))) return

    await deleteFiles(ctx, [
      item.frontImageId,
      item.backImageId,
      item.frontOriginalImageId,
      item.frontEnhancedImageId,
      item.backOriginalImageId,
      item.backEnhancedImageId,
    ])

    await ctx.db.delete(args.id)
  },
})

const photoSide = v.union(v.literal("front"), v.literal("back"))

// WRITE: attach a freshly cleaned-up photo to a piece that's already in the
// closet, and put it on show. The plain cut-out it was made from becomes the
// side's original — unless the side was already cleaned up, in which case
// its original stays the original (a re-clean starts from it, never from the
// previous clean-up) and the previous cleaned-up file is deleted.
export const setEnhancedPhoto = mutation({
  args: {
    device: v.string(),
    id: v.id("items"),
    side: photoSide,
    enhancedImageId: v.id("_storage"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const found = await ctx.db.get("items", args.id)
    const item = owns(found, ownerOf(args.device)) ? found : null
    const shown = item ? (args.side === "front" ? item.frontImageId : item.backImageId) : undefined
    if (!item || !shown) {
      // The piece was deleted, or lost that photo, while the clean-up ran, so
      // there's nothing to attach it to. The new file isn't deleted here: its
      // id comes from the caller, and with more than one closet in storage a
      // caller-supplied id can't be trusted to be a file of theirs.
      return null
    }
    const original =
      (args.side === "front" ? item.frontOriginalImageId : item.backOriginalImageId) ?? shown
    const previous = args.side === "front" ? item.frontEnhancedImageId : item.backEnhancedImageId
    if (previous && previous !== args.enhancedImageId && previous !== original) {
      await deleteFiles(ctx, [previous])
    }
    await ctx.db.patch(
      "items",
      args.id,
      args.side === "front"
        ? {
            frontImageId: args.enhancedImageId,
            frontOriginalImageId: original,
            frontEnhancedImageId: args.enhancedImageId,
          }
        : {
            backImageId: args.enhancedImageId,
            backOriginalImageId: original,
            backEnhancedImageId: args.enhancedImageId,
          }
    )
    return null
  },
})

// WRITE: switch which version of a cleaned-up photo is on show. Both files
// are kept, so this is free to flip back and forth.
export const showPhotoVersion = mutation({
  args: {
    id: v.id("items"),
    side: photoSide,
    version: v.union(v.literal("ORIGINAL"), v.literal("ENHANCED")),
    device: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const item = await ctx.db.get("items", args.id)
    if (!owns(item, ownerOf(args.device))) return null
    const target =
      args.side === "front"
        ? args.version === "ORIGINAL"
          ? item.frontOriginalImageId
          : item.frontEnhancedImageId
        : args.version === "ORIGINAL"
          ? item.backOriginalImageId
          : item.backEnhancedImageId
    if (!target) return null
    await ctx.db.patch(
      "items",
      args.id,
      args.side === "front" ? { frontImageId: target } : { backImageId: target }
    )
    return null
  },
})

// The code prefix of each category, as the closet hands them out
// (categoryPrefix in app/page.tsx).
const CODE_PREFIX: Record<string, string> = {
  SHIRTS: "SH",
  PANTS: "PT",
  SHOES: "SN",
  OUTERWEAR: "JK",
  ACCESSORIES: "AC",
}

// Files a piece added on AUTO under what its photo shows (sortPiece in
// convex/analyze.ts), and stops it waiting to be sorted. Moving to another
// category also gives it that category's next code, in the same shape as one
// added there directly ("PT-03"): one past the highest already in use, so it
// can't repeat a code.
export const applySort = internalMutation({
  args: { id: v.id("items"), category: v.string(), subcategory: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const item = await ctx.db.get("items", args.id)
    if (!item) return null
    if (args.category === item.category) {
      await ctx.db.patch("items", args.id, { subcategory: args.subcategory, autoSort: undefined })
      return null
    }
    const prefix = CODE_PREFIX[args.category] ?? args.category.slice(0, 2)
    const closet = await ctx.db
      .query("items")
      .withIndex("by_owner", (q) => q.eq("owner", item.owner))
      .collect()
    let highest = 0
    for (const other of closet) {
      if (other.category !== args.category || !other.code.startsWith(`${prefix}-`)) continue
      const number = Number(other.code.slice(prefix.length + 1))
      if (Number.isInteger(number) && number > highest) highest = number
    }
    await ctx.db.patch("items", args.id, {
      category: args.category,
      subcategory: args.subcategory,
      code: `${prefix}-${String(highest + 1).padStart(2, "0")}`,
      autoSort: undefined,
    })
    return null
  },
})

export const saveAnalysis = internalMutation({
  args: {
    id: v.id("items"),
    silhouette: v.string(),
    material: v.string(),
    primaryColor: v.object({ hex: v.string(), name: v.string() }),
    // Only ever sent when the item had no name at analysis time (see
    // needsName in convex/analyze.ts) — left optional and only patched
    // when actually provided, so re-running analysis never overwrites a
    // name someone typed by hand, in the Add Item form or the edit menu.
    name: v.optional(v.string()),
    // Left optional and only patched when actually provided (see below) so
    // re-running analysis can't silently wipe out colors you set manually
    // via the edit menu.
    colors: v.optional(v.array(v.object({ hex: v.string(), name: v.string() }))),
    colorShade: v.optional(v.string()),
    // Only ever sent for SHOES items (see convex/analyze.ts) — left optional
    // and only patched when actually provided, so re-running analysis for a
    // non-footwear item (or an older run) can't accidentally wipe out a
    // previously-set flip flag.
    needsFlip: v.optional(v.boolean()),
    // The AI's brand guess — just the brand ("Nike", "New Era"), never a
    // specific product/model (see wantsBrand in convex/analyze.ts). Only
    // ever sent for in-scope categories, and ALWAYS sent (even as "")
    // whenever it is, unlike the other optional fields here. An empty
    // string is treated as "actively clear any previous guess" (see the
    // patch below), not "leave it alone" — re-analysis reflects the LATEST
    // attempt's confidence rather than preserving a possibly-stale answer
    // from an earlier run.
    brand: v.optional(v.string()),
    complementaryColors: v.array(
      v.object({
        category: v.optional(v.string()),
        hex: v.string(),
        name: v.string(),
        // See the schema — strongest-first pairing tier ("EXCELLENT" |
        // "STRONG" | "GOOD"). Optional here so an older caller that doesn't
        // send it still validates.
        tier: v.optional(v.string()),
      })
    ),
    // Fragrance-only analysis (see the schema for full field notes). Sent
    // ONLY for ACCESSORIES/FRAGRANCES items and left undefined for every
    // other category, so the patch below leaves these untouched rather than
    // writing empty structures onto items they make no sense for — same
    // optional-and-only-patched-when-provided convention as needsFlip.
    // Accepts an explicit null, unlike the others here. Analysis sends null
    // when it identified the fragrance but honestly doesn't recall its
    // published note pyramid (see resolveFragranceProfile in
    // convex/analyze.ts) — that's a real answer, and it CLEARS any stored
    // notes rather than leaving an earlier, possibly-invented pyramid in
    // place. undefined still means "not in scope, don't touch".
    fragranceNotes: v.optional(
      v.union(
        v.null(),
        v.object({
          top: v.array(v.string()),
          middle: v.array(v.string()),
          base: v.array(v.string()),
        })
      )
    ),
    longevity: v.optional(v.string()),
    projectionTime: v.optional(v.string()),
    projection: v.optional(v.string()),
    whenToApply: v.optional(
      v.object({
        timeOfDay: v.array(v.string()),
        season: v.array(v.string()),
        temperature: v.array(v.string()),
        setting: v.array(v.string()),
        outfit: v.array(v.string()),
      })
    ),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, {
      silhouette: args.silhouette,
      material: args.material,
      primaryColor: args.primaryColor,
      ...(args.name !== undefined ? { name: args.name } : {}),
      ...(args.colors !== undefined ? { colors: args.colors } : {}),
      ...(args.colorShade !== undefined ? { colorShade: args.colorShade } : {}),
      ...(args.needsFlip !== undefined ? { needsFlip: args.needsFlip } : {}),
      // Explicitly setting a key to `undefined` in a Convex patch clears
      // that field (removes it), unlike omitting the key entirely (which
      // leaves it untouched) — args.brand || undefined turns "" into that
      // clearing `undefined`, while still only including the key at all
      // when the category was in scope (args.brand !== undefined upstream,
      // i.e. analyze.ts actually sent something).
      //
      // `productId` rides along in the same branch purely to retire the
      // deprecated field it replaced (see convex/schema.ts): any in-scope
      // item that still carries an old "Nike Air Force 1"-style value gets
      // it cleared the next time it's analyzed, so the leftover data drains
      // away on its own instead of sitting around looking current. It is
      // unconditionally cleared rather than conditionally, because there is
      // no case where keeping it is right once `brand` is authoritative.
      ...(args.brand !== undefined
        ? { brand: args.brand || undefined, productId: undefined }
        : {}),
      complementaryColors: args.complementaryColors,
      // `?? undefined` is the clearing step: setting a key to undefined in a
      // Convex patch removes the field, so an explicit null from analysis
      // wipes stale notes, while omitting the key entirely (undefined arg)
      // leaves whatever's stored untouched.
      ...(args.fragranceNotes !== undefined
        ? { fragranceNotes: args.fragranceNotes ?? undefined }
        : {}),
      ...(args.longevity !== undefined ? { longevity: args.longevity } : {}),
      ...(args.projectionTime !== undefined ? { projectionTime: args.projectionTime } : {}),
      ...(args.projection !== undefined ? { projection: args.projection } : {}),
      ...(args.whenToApply !== undefined ? { whenToApply: args.whenToApply } : {}),
      analyzedAt: Date.now(),
    })
  },
})