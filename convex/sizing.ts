import { internalMutation, internalQuery, mutation, query } from "./_generated/server"
import { v } from "convex/values"
import type { WithoutSystemFields } from "convex/server"
import type { Doc } from "./_generated/dataModel"
import { GARMENT_TYPES, assessFit } from "./fitMath"
import { checkRoom, ownerOf, owns } from "./device"

// The action that reads a chart image lives in convex/sizingRead.ts, not here.
// It has to, and the reason is worth knowing: calling Claude means
// base64-encoding the image with Buffer, Buffer only exists on Convex's Node
// runtime, and a file opts into that runtime with a "use node" directive —
// which Convex only allows in a file containing nothing but actions. This file
// has queries and mutations, so the action had to move out. convex/analyze.ts
// and convex/analyzeOutfit.ts are "use node" for exactly the same reason.

// ---------------------------------------------------------------------------
// Body profile — one row, always
// ---------------------------------------------------------------------------

export const getBodyProfile = query({
  args: { device: v.string() },
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    return await ctx.db.query("bodyProfile").withIndex("by_owner", (q) => q.eq("owner", owner)).first()
  },
})

// Upsert. There is deliberately no "create profile" path for the UI to get
// wrong: whether this is the first save or the fiftieth, the caller sends the
// fields it has and this merges them into the single row.
//
// Every field is optional, and `null` is distinct from absent: absent leaves
// the stored value alone, null clears it. Without that distinction there is no
// way to delete a tape measurement you no longer trust.
export const saveBodyProfile = mutation({
  args: {
    device: v.string(),
    heightCm: v.optional(v.union(v.number(), v.null())),
    weightKg: v.optional(v.union(v.number(), v.null())),
    sex: v.optional(v.union(v.string(), v.null())),
    units: v.optional(v.string()),
    chestCm: v.optional(v.union(v.number(), v.null())),
    waistCm: v.optional(v.union(v.number(), v.null())),
    hipCm: v.optional(v.union(v.number(), v.null())),
    inseamCm: v.optional(v.union(v.number(), v.null())),
    shoulderCm: v.optional(v.union(v.number(), v.null())),
    sleeveCm: v.optional(v.union(v.number(), v.null())),
    fitPreference: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    type ProfileFields = WithoutSystemFields<Doc<"bodyProfile">>

    const fields: Partial<ProfileFields> = {}
    const put = <K extends keyof ProfileFields>(
      key: K,
      value: ProfileFields[K] | null | undefined
    ) => {
      if (value === undefined) return
      // Stored as undefined rather than null so a cleared field genuinely
      // goes away: a null left in the document would read back as a
      // measurement of zero in any code that only checks for undefined.
      fields[key] = value === null ? undefined : value
    }

    put("heightCm", args.heightCm)
    put("weightKg", args.weightKg)
    put("sex", args.sex)
    put("units", args.units)
    put("chestCm", args.chestCm)
    put("waistCm", args.waistCm)
    put("hipCm", args.hipCm)
    put("inseamCm", args.inseamCm)
    put("shoulderCm", args.shoulderCm)
    put("sleeveCm", args.sleeveCm)
    put("fitPreference", args.fitPreference)

    // updatedAt is spread last so it is always present, which is what makes
    // this object a complete row on the insert path without a cast.
    const owner = ownerOf(args.device)
    const existing = await ctx.db
      .query("bodyProfile")
      .withIndex("by_owner", (q) => q.eq("owner", owner))
      .first()
    if (existing) {
      await ctx.db.patch(existing._id, { ...fields, updatedAt: Date.now() })
      return existing._id
    }
    return await ctx.db.insert("bodyProfile", { ...fields, owner, updatedAt: Date.now() })
  },
})

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

// The fit verdict is attached here, computed on read, so the client never has
// to ask for it and can never render a stale one. Editing your weight
// re-renders every card on the page because this query re-runs — which is the
// whole reason the verdict isn't a stored field (see convex/schema.ts).
export const listCharts = query({
  // The client's CURRENT unit choice, which can differ from the saved one
  // while the toggle has been flipped but not saved. Passed in rather than
  // read off the profile so the prose in `summary` can't end up describing
  // gaps in inches while the table beside it shows centimetres.
  args: { device: v.string(), unitsImperial: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const owner = ownerOf(args.device)
    const charts = await ctx.db
      .query("sizeCharts")
      .withIndex("by_owner", (q) => q.eq("owner", owner))
      .order("desc")
      .collect()
    const profile = await ctx.db
      .query("bodyProfile")
      .withIndex("by_owner", (q) => q.eq("owner", owner))
      .first()
    const unitsImperial = args.unitsImperial ?? profile?.units !== "METRIC"

    return await Promise.all(
      charts.map(async (chart) => ({
        ...chart,
        imageUrl: await ctx.storage.getUrl(chart.imageId),
        fit: assessFit({
          garmentType: chart.garmentType,
          measurementBasis: chart.measurementBasis,
          sizeRun: chart.sizeRun,
          sizes: chart.sizes,
          profile: profile ?? null,
          unitsImperial,
        }),
      }))
    )
  },
})

export const loadChart = internalQuery({
  args: { id: v.id("sizeCharts") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.id)
  },
})

export const createChart = mutation({
  args: {
    device: v.string(),
    garmentType: v.string(),
    imageId: v.id("_storage"),
    label: v.optional(v.string()),
    brand: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!(GARMENT_TYPES as readonly string[]).includes(args.garmentType)) {
      throw new Error(`Unknown garment type: ${args.garmentType}`)
    }
    const owner = ownerOf(args.device)
    await checkRoom(ctx, "sizeCharts", owner)
    return await ctx.db.insert("sizeCharts", {
      owner,
      garmentType: args.garmentType,
      imageId: args.imageId,
      label: args.label,
      brand: args.brand,
      createdAt: Date.now(),
    })
  },
})

// Changing the garment type re-picks the size with no new API call, because
// the chart's numbers are already stored and only the ease assumption moved.
// That is the practical payoff of keeping the arithmetic out of the model:
// correcting "this is a jacket, not a sweater" is instant and free.
export const updateChart = mutation({
  args: {
    device: v.string(),
    id: v.id("sizeCharts"),
    garmentType: v.optional(v.string()),
    label: v.optional(v.union(v.string(), v.null())),
    brand: v.optional(v.union(v.string(), v.null())),
    // Correcting the model's BODY/GARMENT call by hand. The one field most
    // worth being able to override, since it is both the easiest to get
    // wrong and the most consequential.
    measurementBasis: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const patch: Record<string, unknown> = {}
    if (args.garmentType !== undefined) {
      if (!(GARMENT_TYPES as readonly string[]).includes(args.garmentType)) {
        throw new Error(`Unknown garment type: ${args.garmentType}`)
      }
      patch.garmentType = args.garmentType
    }
    if (args.measurementBasis !== undefined) {
      if (args.measurementBasis !== "BODY" && args.measurementBasis !== "GARMENT") {
        throw new Error(`Unknown measurement basis: ${args.measurementBasis}`)
      }
      patch.measurementBasis = args.measurementBasis
    }
    if (args.label !== undefined) patch.label = args.label === null ? undefined : args.label
    if (args.brand !== undefined) patch.brand = args.brand === null ? undefined : args.brand
    if (Object.keys(patch).length === 0) return
    if (!owns(await ctx.db.get(args.id), ownerOf(args.device))) return
    await ctx.db.patch(args.id, patch)
  },
})

// Keeps a chart. Only the numbers are being kept — the recommendation is
// derived on read (see listCharts) and is never written down, so saving a
// chart can't pin a size that later stops being right for you.
export const saveChart = mutation({
  args: { device: v.string(), id: v.id("sizeCharts") },
  handler: async (ctx, args) => {
    if (!owns(await ctx.db.get(args.id), ownerOf(args.device))) return
    await ctx.db.patch(args.id, { saved: true })
  },
})

export const deleteChart = mutation({
  args: { device: v.string(), id: v.id("sizeCharts") },
  handler: async (ctx, args) => {
    const chart = await ctx.db.get(args.id)
    if (!owns(chart, ownerOf(args.device))) return
    // The blob goes with the row. Convex storage isn't reference-counted, so
    // deleting only the document would leave the image behind forever with
    // nothing pointing at it.
    await ctx.storage.delete(chart.imageId)
    await ctx.db.delete(args.id)
  },
})

export const saveChartRead = internalMutation({
  args: {
    id: v.id("sizeCharts"),
    chartUnit: v.optional(v.string()),
    measurementBasis: v.optional(v.string()),
    sizeRun: v.optional(v.string()),
    basisEvidence: v.optional(v.string()),
    sizes: v.optional(
      v.array(
        v.object({
          label: v.string(),
          measurements: v.array(
            v.object({
              name: v.string(),
              value: v.number(),
              printedAs: v.optional(v.string()),
              doubled: v.optional(v.boolean()),
              printedValue: v.optional(v.number()),
            })
          ),
        })
      )
    ),
    readNotes: v.optional(v.string()),
    readError: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { id, ...rest } = args
    await ctx.db.patch(id, { ...rest, readAt: Date.now() })
  },
})
