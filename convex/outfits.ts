import { query, mutation, internalMutation, type QueryCtx } from "./_generated/server"
import { ConvexError, v } from "convex/values"
import { Id } from "./_generated/dataModel"
import { ownerOf, owns } from "./device"

// A piece as one closet sees it: missing if it's been deleted, or if it's
// another device's. An outfit only ever shows pieces from its own closet.
async function pieceOf(ctx: QueryCtx, owner: string, id: Id<"items"> | undefined) {
  if (!id) return null
  const item = await ctx.db.get(id)
  return owns(item, owner) ? item : null
}

export const getAllOutfits = query({
  args: { device: v.string() },
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    const outfits = await ctx.db
      .query("outfits")
      .withIndex("by_owner", (q) => q.eq("owner", owner))
      .order("desc")
      .collect()

    return await Promise.all(
      outfits.map(async (outfit) => {
        const [shirt, pants, shoes, hoodie, jacket] = await Promise.all([
          pieceOf(ctx, owner, outfit.shirtId),
          pieceOf(ctx, owner, outfit.pantsId),
          pieceOf(ctx, owner, outfit.shoesId),
          pieceOf(ctx, owner, outfit.hoodieId),
          pieceOf(ctx, owner, outfit.jacketId),
        ])

        const [shirtImageUrl, pantsImageUrl, shoesImageUrl, hoodieImageUrl, jacketImageUrl] =
          await Promise.all([
            shirt?.frontImageId ? ctx.storage.getUrl(shirt.frontImageId) : null,
            pants?.frontImageId ? ctx.storage.getUrl(pants.frontImageId) : null,
            shoes?.frontImageId ? ctx.storage.getUrl(shoes.frontImageId) : null,
            hoodie?.frontImageId ? ctx.storage.getUrl(hoodie.frontImageId) : null,
            jacket?.frontImageId ? ctx.storage.getUrl(jacket.frontImageId) : null,
          ])

        // Accessories are a variable-length list rather than four named slots,
        // so they resolve as an array. Only outfits built before accessories
        // existed lack the field, hence the ?? [].
        //
        // Items are fetched first and URLs second, in two waves, rather than
        // fetching and resolving each accessory in one pass — a deleted item
        // comes back null from db.get, and asking storage for its file would
        // throw rather than yield null. Nulls are dropped here so the grid
        // never has to reason about holes in the list.
        const accessories = await Promise.all(
          (outfit.accessoryIds ?? []).map((id) => pieceOf(ctx, owner, id))
        )
        const accessoryImageUrls = (
          await Promise.all(
            accessories.map((accessory) =>
              accessory?.frontImageId ? ctx.storage.getUrl(accessory.frontImageId) : null
            )
          )
        ).filter((url): url is string => url !== null)

        return {
          ...outfit,
          shirtImageUrl,
          pantsImageUrl,
          shoesImageUrl,
          hoodieImageUrl,
          jacketImageUrl,
          accessoryImageUrls,
        }
      })
    )
  },
})

// What each kind of piece is worn as in an outfit, in the order an outfit
// lists them. OUTERWEAR 1 is the layer under OUTERWEAR 2.
const SLOTS = [
  ["shirtId", "SHIRT"],
  ["pantsId", "PANTS"],
  ["shoesId", "FOOTWEAR"],
  ["hoodieId", "OUTERWEAR 1"],
  ["jacketId", "OUTERWEAR 2"],
] as const

export const getOutfit = query({
  args: { device: v.string(), id: v.id("outfits") },
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    const outfit = await ctx.db.get(args.id)
    if (!owns(outfit, owner)) return null

    const slotted: { id: Id<"items">; slot: string }[] = []
    for (const [field, slot] of SLOTS) {
      const id = outfit[field]
      if (id) slotted.push({ id, slot })
    }
    for (const id of outfit.accessoryIds) slotted.push({ id, slot: "ACCESSORY" })

    const items = await Promise.all(slotted.map(({ id }) => pieceOf(ctx, owner, id)))

    const pieces = []
    for (const [i, item] of items.entries()) {
      if (!item) continue
      pieces.push({
        _id: item._id,
        category: item.category,
        code: item.code,
        name: item.name,
        slot: slotted[i].slot,
        frontImageUrl: item.frontImageId ? await ctx.storage.getUrl(item.frontImageId) : null,
      })
    }

    return { ...outfit, pieces }
  },
})

// The category every piece of an outfit has to be from, by where it's worn.
const SLOT_CATEGORIES = {
  shirtId: "SHIRTS",
  pantsId: "PANTS",
  shoesId: "SHOES",
  hoodieId: "OUTERWEAR",
  jacketId: "OUTERWEAR",
} as const

export const createOutfit = mutation({
  args: {
    device: v.string(),
    shirtId: v.optional(v.id("items")),
    pantsId: v.optional(v.id("items")),
    shoesId: v.optional(v.id("items")),
    hoodieId: v.optional(v.id("items")),
    jacketId: v.optional(v.id("items")),
    accessoryIds: v.array(v.id("items")),
  },
  returns: v.id("outfits"),
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    // An outfit is at least a shirt, pants and footwear. The builder won't
    // offer to save without them either; this is for anything that asks
    // anyway.
    if (!args.shirtId || !args.pantsId || !args.shoesId) {
      throw new ConvexError("Pick a shirt, pants and footwear first")
    }
    const wanted: { id: Id<"items">; category: string }[] = []
    for (const [field, category] of Object.entries(SLOT_CATEGORIES)) {
      const id = args[field as keyof typeof SLOT_CATEGORIES]
      if (id) wanted.push({ id, category })
    }
    for (const id of args.accessoryIds) wanted.push({ id, category: "ACCESSORIES" })

    const seen = new Set<string>()
    for (const { id, category } of wanted) {
      const piece = await pieceOf(ctx, owner, id)
      if (!piece) throw new ConvexError("That piece isn't in this closet")
      if (piece.category !== category) throw new ConvexError("That piece doesn't go in that part of an outfit")
      if (seen.has(id)) throw new ConvexError("An outfit can't hold the same piece twice")
      seen.add(id)
    }
    return await ctx.db.insert("outfits", {
      owner,
      shirtId: args.shirtId,
      pantsId: args.pantsId,
      shoesId: args.shoesId,
      hoodieId: args.hoodieId,
      jacketId: args.jacketId,
      accessoryIds: args.accessoryIds,
      createdAt: Date.now(),
    })
  },
})

// Deletes an outfit and nothing else. Unlike items.deleteItem, which also
// removes the item's uploaded photos from storage, an outfit owns no files —
// it only holds references to items that still exist in the closet. Deleting
// the outfit must leave every piece in it untouched.
export const deleteOutfit = mutation({
  args: { device: v.string(), id: v.id("outfits") },
  handler: async (ctx, args) => {
    const outfit = await ctx.db.get(args.id)
    if (!owns(outfit, ownerOf(args.device))) return
    await ctx.db.delete(args.id)
  },
})

export const saveOutfitAnalysis = internalMutation({
  args: {
    id: v.id("outfits"),
    name: v.string(),
    description: v.string(),
    kind: v.string(),
    rating: v.number(),
    ratingBreakdown: v.object({
      silhouette: v.number(),
      color: v.number(),
      proportion: v.number(),
      cohesion: v.number(),
      footwearAccessories: v.number(),
    }),
    strengths: v.array(v.string()),
    weaknesses: v.array(v.string()),
    suggestions: v.array(v.string()),
    biggestStrength: v.string(),
    biggestWeakness: v.string(),
    highestImpactImprovement: v.string(),
    whenToWear: v.string(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, {
      name: args.name,
      description: args.description,
      kind: args.kind,
      rating: args.rating,
      ratingBreakdown: args.ratingBreakdown,
      strengths: args.strengths,
      weaknesses: args.weaknesses,
      suggestions: args.suggestions,
      biggestStrength: args.biggestStrength,
      biggestWeakness: args.biggestWeakness,
      highestImpactImprovement: args.highestImpactImprovement,
      whenToWear: args.whenToWear,
      analyzedAt: Date.now(),
    })
  },
})