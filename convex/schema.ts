import { defineSchema, defineTable } from "convex/server"
import { v } from "convex/values"

export default defineSchema({
  items: defineTable({
    category: v.string(),
    subcategory: v.optional(v.string()),
    code: v.string(),
    name: v.optional(v.string()),
    frontImageId: v.optional(v.id("_storage")),
    backImageId: v.optional(v.id("_storage")),
    // Both versions of a photo that's been through the AI clean-up (ENHANCE
    // PHOTOS — see convex/enhance.ts and app/photoPipeline.ts). frontImageId
    // and backImageId stay "the photo on show" for everything that reads
    // them; these record what it could be switched to. Set in pairs, and only
    // for a side that has a cleaned-up version: the plain cut-out is kept
    // because the AI redraws the piece, and you may prefer the real thing.
    // Analysis reads the original when there is one, since its colours are
    // the photographed ones rather than the model's.
    frontOriginalImageId: v.optional(v.id("_storage")),
    frontEnhancedImageId: v.optional(v.id("_storage")),
    backOriginalImageId: v.optional(v.id("_storage")),
    backEnhancedImageId: v.optional(v.id("_storage")),
    silhouette: v.optional(v.string()),
    material: v.optional(v.string()),
    // User-provided hints from the Add Item form's "ADDITIONAL INFO" section.
    // These aren't shown as the final answer anywhere — they're passed into
    // the AI prompt as context clues alongside the photo.
    materialHint: v.optional(v.string()),
    silhouetteHint: v.optional(v.string()),
    // Also from "ADDITIONAL INFO", but unlike the hints above this is saved
    // and shown as-is (e.g. "$67") — it isn't fed to the AI prompt.
    itemValue: v.optional(v.string()),
    // Legacy single-color field. Kept for backward compatibility with items
    // analyzed/edited before multi-color support was added — the UI falls
    // back to [primaryColor] wherever `colors` below is empty/unset, so
    // nothing already saved disappears. New edits/analyses write to
    // `colors` instead (and mirror the first entry back into this field).
    primaryColor: v.optional(v.object({ hex: v.string(), name: v.string() })),
    // Ordered most-prominent-first.
    colors: v.optional(v.array(v.object({ hex: v.string(), name: v.string() }))),
    // "LIGHT" | "DARK", or unset (shown as "-" in the UI).
    colorShade: v.optional(v.string()),
    // Recommended colors for the OTHER pieces of an outfit built around
    // this item — see buildPairingGuidance/resolvePairColors in
    // convex/analyze.ts. Ordered strongest-first, at most one entry per
    // broad color family, and `name`/`hex` always come from the shared
    // ITEM_COLOR_PALETTE rather than from the model, so every suggestion is
    // a color the closet can actually contain.
    complementaryColors: v.optional(
      v.array(
        v.object({
          // Optional so older items analyzed before we removed clothing-type
          // tagging (e.g. "PANTS", "SHOES") still pass schema validation.
          // New analyses never set this field.
          category: v.optional(v.string()),
          hex: v.string(),
          name: v.string(),
          // "EXCELLENT" | "STRONG" | "GOOD" — how strong the pairing is,
          // so an excellent match is distinguishable from a merely
          // acceptable one rather than the list being a flat ranking.
          // Optional because items analyzed before tiers existed have
          // entries without it; the UI treats a missing tier as unlabeled
          // rather than guessing one.
          tier: v.optional(v.string()),
        })
      )
    ),
    // Shown as a "TIMES WORN" stat on the item detail page and used by the
    // grid's SORT BY → MOST WORN option. Always initialized to 0 at
    // createItem time; nothing increments it yet — that's a future feature
    // (e.g. a "log a wear" button) this field is just laying the groundwork
    // for.
    timesWorn: v.optional(v.number()),
    // Heart toggle on the closet grid tile. Optional rather than defaulted so
    // every item that already exists stays valid without a migration — an
    // unset value and `false` mean the same thing everywhere it's read, and
    // toggleFavorite in convex/items.ts writes an explicit boolean the first
    // time a piece is hearted. Set by hand only; nothing in the AI analysis
    // touches it.
    favorite: v.optional(v.boolean()),
    // Only ever set for SHOES items — true if the AI determined the shoe's
    // toe points left in the photo, so the display (grid + item detail) knows
    // to flip it horizontally so every shoe in the closet reads as pointing
    // right. Unset for every other category, and unset until the item has
    // been analyzed at least once.
    needsFlip: v.optional(v.boolean()),
    // The AI's best-effort guess at the item's BRAND alone — "Nike",
    // "New Era", "Dior" — never a specific product/model. Only ever
    // requested for SHOES and the ACCESSORIES/HATS and
    // ACCESSORIES/FRAGRANCES subcategories (see wantsBrand in
    // convex/analyze.ts), where a photo realistically carries a legible
    // logo or an iconic enough design. Left unset whenever the AI wasn't
    // confident, or the item's (category, subcategory) is out of scope —
    // never a placeholder/guessed value.
    //
    // It can also be typed in from the edit menu, on any piece. Analysis
    // only replaces it on the pieces it looks for a brand on.
    brand: v.optional(v.string()),
    // The size on the piece's label — "M", "32x30", "10.5", "100 ML". Typed
    // in from the edit menu; nothing else sets it.
    size: v.optional(v.string()),
    // A sentence or two about the piece, written by analysis: the fabric, the
    // details in the photo (a graphic, embroidery, hardware) and the cut, or
    // for a fragrance, how it reads. ABOUT on the piece's page. Every
    // analysis replaces it, and clears it if none came back, so it can't go
    // on describing an old photo.
    description: v.optional(v.string()),
    // DEPRECATED — superseded by `brand` above. Held a specific brand +
    // product/model guess ("Nike Air Force 1", "Dior Sauvage") back when
    // the AI was asked to pin the exact product. That proved both harder
    // and less useful than just the brand: naming the model required
    // evidence distinguishing it from everything else in the same brand's
    // lineup, so a plainly legible logo on its own still had to return
    // nothing.
    //
    // Kept in the schema ONLY so items still carrying an old value keep
    // passing schema validation — nothing reads it any more, and
    // saveAnalysis actively clears it whenever it writes `brand` (see
    // convex/items.ts), so it empties out on its own as in-scope items get
    // re-analyzed. Safe to drop from the schema once no document has it.
    productId: v.optional(v.string()),

    // ---- Fragrance-only analysis ----------------------------------------
    // Everything below is only ever set for ACCESSORIES/FRAGRANCES items
    // (see wantsFragranceProfile in convex/analyze.ts). A fragrance has no
    // meaningful silhouette or material, so the item detail page swaps those
    // rows out for these; they stay unset — and unrendered — for every other
    // category. All optional, so items analyzed before this shipped and
    // every non-fragrance item still validate.

    // The scent pyramid. Each tier holds a few short note names ("bergamot",
    // "oakmoss"), ordered most to least prominent within that tier.
    fragranceNotes: v.optional(
      v.object({
        top: v.array(v.string()),
        middle: v.array(v.string()),
        base: v.array(v.string()),
      })
    ),
    // How long the fragrance is detectable on skin at all, as a short range
    // e.g. "8-10 HOURS". This is what the PERFORMANCE row displays.
    longevity: v.optional(v.string()),
    // How long NOTICEABLE PROJECTION lasts before it drops to a skin scent —
    // always shorter than `longevity` above, and validated as such (see
    // resolveFragranceProfile in convex/analyze.ts).
    //
    // Not currently displayed: the panel shows projection strength and
    // longevity, which are the two figures people actually quote. It's still
    // stored because producing it is what forces the model to separate throw
    // from lifespan instead of reporting one number twice — and having it on
    // the document means it can be surfaced later without a re-analysis.
    projectionTime: v.optional(v.string()),
    // "STRONG" | "MEDIUM" | "LOW" — how far the fragrance throws overall.
    projection: v.optional(v.string()),
    // When this fragrance is most appropriate to wear. Each array holds the
    // AI's SELECTED recommendations for that category, ordered strongest
    // first, drawn from a fixed option list per category (see
    // FRAGRANCE_WHEN_CATEGORIES in convex/analyze.ts, mirrored in
    // app/item/[id]/page.tsx). The UI shows these selections collapsed by
    // default and reveals the unselected remainder of each list on click, so
    // what's stored here is deliberately just the picks, not the whole list.
    whenToApply: v.optional(
      v.object({
        timeOfDay: v.array(v.string()),
        season: v.array(v.string()),
        temperature: v.array(v.string()),
        setting: v.array(v.string()),
        // Outfit AESTHETICS this fragrance suits ("Elevated Casual",
        // "Dark / Edgy") — judged from the scent's character, never from the
        // color or look of the bottle.
        outfit: v.array(v.string()),
      })
    ),

    analyzedAt: v.optional(v.number()),
    createdAt: v.number(),

    // Written for a short while by an Add Item form that left the category to
    // analysis, and no longer read or written: the form now has you pick it,
    // and checks it against the photo first. It stays so any piece still
    // carrying it matches the schema.
    autoSort: v.optional(v.union(v.literal("CATEGORY"), v.literal("TYPE"))),

    // The browser this piece belongs to: its private key (convex/device.ts).
    // Every function reads and writes only the caller's own documents, so
    // each device has a closet of its own. Optional because the closet from
    // before each device got its own has none: claimOldCloset hands it to a
    // device (convex/ai.ts). The same goes for every table below.
    owner: v.optional(v.string()),
  }).index("by_owner", ["owner"]),

  outfits: defineTable({
    shirtId: v.optional(v.id("items")),
    pantsId: v.optional(v.id("items")),
    shoesId: v.optional(v.id("items")),
    // The outfit builder's two outerwear layers: OUTERWEAR 1, the one worn
    // underneath (a hoodie), and OUTERWEAR 2 over it (any other outerwear).
    // Outfits from before there were two only ever have jacketId.
    hoodieId: v.optional(v.id("items")),
    jacketId: v.optional(v.id("items")),
    // The builder's HAT, CHAIN and BAG, at most one of each. Outfits from
    // before the builder had those rows can hold any accessories here.
    accessoryIds: v.array(v.id("items")),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    kind: v.optional(v.string()),
    // The overall rating: the average of the three scores below, to one
    // decimal place (an outfit rated before them has a whole number).
    rating: v.optional(v.number()),
    // What an outfit is rated on, each 1-10 (convex/analyzeOutfit.ts):
    // cohesion, how well the colours, textures, patterns and pieces
    // complement each other; silhouette, how well the proportions, fit,
    // layering and overall shape work together; style, how intentional,
    // distinctive and appealing it is. With a sentence or two on each.
    scores: v.optional(v.object({ cohesion: v.number(), silhouette: v.number(), style: v.number() })),
    scoreNotes: v.optional(v.object({ cohesion: v.string(), silhouette: v.string(), style: v.string() })),
    // From before the three scores: five sub-scores, and the three "biggest"
    // lines below, which nothing showed. Rating an outfit again clears them.
    ratingBreakdown: v.optional(
      v.object({
        silhouette: v.number(),
        color: v.number(),
        proportion: v.number(),
        cohesion: v.number(),
        footwearAccessories: v.number(),
      })
    ),
    strengths: v.optional(v.array(v.string())),
    weaknesses: v.optional(v.array(v.string())),
    suggestions: v.optional(v.array(v.string())),
    biggestStrength: v.optional(v.string()),
    biggestWeakness: v.optional(v.string()),
    highestImpactImprovement: v.optional(v.string()),
    whenToWear: v.optional(v.string()),
    analyzedAt: v.optional(v.number()),
    createdAt: v.number(),
    owner: v.optional(v.string()),
  }).index("by_owner", ["owner"]),

  // One row per device. The person's own measurements, used to read a size
  // chart against. Height/weight/sex are what the form asks for up front
  // because almost everyone knows those; the tape measurements below are
  // optional and, where present, REPLACE the estimate rather than
  // supplementing it (see convex/sizing.ts) — a number you measured beats
  // any number inferred from height and weight.
  //
  // Everything is stored in metric regardless of what the form displays.
  // The unit toggle is a display preference only, so switching it can never
  // alter a saved figure.
  bodyProfile: defineTable({
    heightCm: v.optional(v.number()),
    weightKg: v.optional(v.number()),
    // "MALE" | "FEMALE". Not a boolean: size charts are published per
    // gendered size run, and a chart read as a men's run has to be compared
    // against men's proportions.
    sex: v.optional(v.string()),
    // "IMPERIAL" | "METRIC" — which units the form shows. Display only.
    units: v.optional(v.string()),
    // Optional tape measurements, in cm. Body measurements, not garment.
    chestCm: v.optional(v.number()),
    waistCm: v.optional(v.number()),
    hipCm: v.optional(v.number()),
    inseamCm: v.optional(v.number()),
    shoulderCm: v.optional(v.number()),
    sleeveCm: v.optional(v.number()),
    // "SNUG" | "TRUE_TO_SIZE" | "RELAXED". Shifts the target garment width,
    // so the same chart can recommend different sizes for two people with
    // identical measurements who like their clothes differently.
    fitPreference: v.optional(v.string()),
    updatedAt: v.number(),
    owner: v.optional(v.string()),
  }).index("by_owner", ["owner"]),

  // One uploaded size chart — a photo or screenshot of a brand's size table,
  // plus what was read off it and the fit verdict computed from it.
  sizeCharts: defineTable({
    label: v.optional(v.string()),
    brand: v.optional(v.string()),
    // SWEATER / HOODIE / JACKET / PANTS / … see GARMENT_TYPES in
    // convex/fitMath.ts. Decides which body measurement drives the size pick
    // and how much ease the garment is expected to carry.
    garmentType: v.string(),
    imageId: v.id("_storage"),

    // ---- what the vision pass read off the image ----
    // "CM" | "IN", as printed on the chart. Values below are normalized to
    // cm on the way in, so this is kept only so the UI can say which unit
    // the original was in.
    chartUnit: v.optional(v.string()),
    // THE single most important field on this table. A size chart's "chest"
    // column is one of two completely different things: the chest the
    // garment is meant to FIT (body), or the chest the garment itself
    // MEASURES laid flat (garment). The same 56cm means a size M in one
    // reading and a size XXL in the other, so guessing here is the main way
    // chart-reading goes wrong. "BODY" | "GARMENT".
    measurementBasis: v.optional(v.string()),
    // "MENS" | "WOMENS" | "UNISEX" — which size run the chart publishes.
    sizeRun: v.optional(v.string()),
    // The actual printed words the BODY/GARMENT call above was made from
    // ("to fit chest", "garment measured flat"). Stored so the UI can show
    // what the reading was based on rather than asking anyone to take it on
    // faith, and asked for BEFORE the call itself in the prompt so the
    // answer follows the evidence instead of the reverse.
    basisEvidence: v.optional(v.string()),
    // Column names vary endlessly by brand ("body length", "HPS to hem",
    // "1/2 chest"), so rows are stored as free-form name/value pairs rather
    // than fixed columns. Values are cm.
    sizes: v.optional(
      v.array(
        v.object({
          label: v.string(),
          measurements: v.array(
            v.object({
              // One of the canonical names in CANONICAL_MEASUREMENTS
              // (convex/fitMath.ts), so the comparison code never has to
              // pattern-match a brand's wording.
              name: v.string(),
              // Full circumference (or full length) in cm. Charts that print
              // half-measures — "1/2 chest", "pit to pit", or just "width" —
              // are doubled on the way in, which is why `printedAs` is kept:
              // the number here will not match the number on the image.
              value: v.number(),
              printedAs: v.optional(v.string()),
              // Whether `value` is twice what the chart printed. Recorded
              // rather than re-derived from `printedAs` in the UI, so the
              // table marks exactly the columns the arithmetic actually
              // doubled instead of a second guess at the same question.
              doubled: v.optional(v.boolean()),
              // The figure exactly as the chart prints it, in `chartUnit` —
              // before the unit conversion, before any doubling, before the
              // scale repair. `value` is the number the arithmetic needs and
              // this is the number on the image, and when the two disagree
              // the only way to check the reading against the picture is to
              // have kept both. Optional because charts read before this
              // field existed don't carry it.
              printedValue: v.optional(v.number()),
            })
          ),
        })
      )
    ),
    // Anything about the chart worth surfacing but not expressible as a
    // number — e.g. "lengths are listed for the tall fit only".
    readNotes: v.optional(v.string()),
    readError: v.optional(v.string()),
    readAt: v.optional(v.number()),

    // Whether you've deliberately kept this chart. A chart is written as soon
    // as it's added, because reading the image needs a row and a stored blob
    // to work from — but until this is set it's a draft: the numbers above
    // are provisional and the switcher marks it UNSAVED.
    //
    // Note what this does NOT do: it never freezes the recommendation. What a
    // saved chart keeps is the table that was read off the image. The size it
    // suggests is still derived on every read from your current measurements,
    // so it moves when you do.
    saved: v.optional(v.boolean()),

    // No fit verdict is stored here on purpose. Picking a size from `sizes`
    // above plus bodyProfile is pure arithmetic over two small documents
    // (convex/fitMath.ts), so the query computes it on read instead. That
    // costs nothing, and it removes the whole staleness problem a stored
    // verdict creates: edit your weight and every chart's recommendation
    // re-renders immediately, with no way for a saved figure to disagree
    // with the measurements it was derived from.

    createdAt: v.number(),
    owner: v.optional(v.string()),
  }).index("by_owner", ["owner"]),

  // When the closet was last backed up (EXPORT under BACKUP in the ☰ menu).
  // One row per device, written by convex/backup.ts. The backup file itself
  // never comes here: it goes from the browser straight to wherever you save
  // it. Not itself part of a backup, so restoring one doesn't change it.
  backupStatus: defineTable({
    lastExportedAt: v.number(),
    owner: v.optional(v.string()),
  }).index("by_owner", ["owner"]),

  // From when AI took a passcode: the devices that had unlocked it. Nothing
  // reads it any more, since AI is on for every device; it stays so rows
  // already in it still have a table to belong to. Not part of a backup.
  unlockedDevices: defineTable({
    owner: v.string(),
    unlockedAt: v.number(),
  }).index("by_owner", ["owner"]),
})