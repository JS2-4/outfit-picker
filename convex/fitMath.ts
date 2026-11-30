// Size-chart arithmetic, kept deliberately free of Convex imports.
//
// Everything here is a plain function of its arguments. That is what lets the
// fit verdict be recomputed inside a query on every read (convex/sizing.ts)
// rather than stored on the chart row: there is no API call and no I/O in this
// file, so re-deriving a recommendation costs nothing and can never disagree
// with the measurements it came from.
//
// The division of labour in this feature is the point. A model reads the chart
// image, because transcribing a table off a screenshot is genuinely a vision
// problem. Choosing a size from that table is arithmetic, so it happens here —
// which means the explanation shown to the user is generated from the same
// numbers that produced the answer, and cannot drift away from them.

export const GARMENT_TYPES = [
  "T_SHIRT",
  "SHIRT",
  "SWEATER",
  "HOODIE",
  "JACKET",
  "COAT",
  "PANTS",
  "SHORTS",
  "SKIRT",
  "DRESS",
] as const
export type GarmentType = (typeof GARMENT_TYPES)[number]

export const GARMENT_LABELS: Record<GarmentType, string> = {
  T_SHIRT: "T-SHIRT",
  SHIRT: "SHIRT",
  SWEATER: "SWEATER",
  HOODIE: "HOODIE",
  JACKET: "JACKET",
  COAT: "COAT",
  PANTS: "PANTS",
  SHORTS: "SHORTS",
  SKIRT: "SKIRT",
  DRESS: "DRESS",
}

// The vision pass is required to map every column it reads to one of these,
// so nothing downstream has to pattern-match a brand's wording ("HPS to hem",
// "1/2 chest", "inside leg"). A column that fits none of them is dropped
// rather than guessed at.
export const CANONICAL_MEASUREMENTS = [
  "CHEST",
  "WAIST",
  "HIP",
  "INSEAM",
  "SHOULDER",
  "SLEEVE",
  // Sleeve measured from the centre back seam, which includes half the
  // shoulders. Kept separate from SLEEVE because the two differ by most of a
  // shoulder width, and a dropped-shoulder garment makes the gap bigger still.
  // Comparing one against a shoulder-to-wrist figure produces an alarming
  // number that means nothing, so this one is reported and never judged.
  "SLEEVE_CB",
  "LENGTH",
] as const
export type MeasurementName = (typeof CANONICAL_MEASUREMENTS)[number]

// Circumferences compare against the body plus ease; lengths compare against
// the body directly. Mixing the two up is how a sleeve length ends up being
// told it needs 18cm of room.
const CIRCUMFERENCES = new Set<MeasurementName>(["CHEST", "WAIST", "HIP"])

// Which single measurement decides the size. A top is chosen on the chest
// even when the chart also lists a waist; trousers are chosen on the waist.
export const DRIVER: Record<GarmentType, MeasurementName> = {
  T_SHIRT: "CHEST",
  SHIRT: "CHEST",
  SWEATER: "CHEST",
  HOODIE: "CHEST",
  JACKET: "CHEST",
  COAT: "CHEST",
  DRESS: "CHEST",
  PANTS: "WAIST",
  SHORTS: "WAIST",
  SKIRT: "WAIST",
}

// Ease: how much wider than the body a garment of this type is cut, in cm, at
// a fit most people would call true to size. A hoodie carries far more than a
// dress shirt, which is the whole reason garment type is a field on the chart
// rather than a label — change a chart from SWEATER to JACKET and the
// recommendation moves a size, with no new API call.
//
// These are deliberately round numbers. They are a convention for reading a
// chart, not a measurement of anything, and pretending to a decimal place
// would be false precision.
const EASE_BY_MEASUREMENT: Record<GarmentType, Partial<Record<MeasurementName, number>>> = {
  T_SHIRT: { CHEST: 10, WAIST: 12, HIP: 12 },
  SHIRT: { CHEST: 13, WAIST: 15, HIP: 15 },
  SWEATER: { CHEST: 15, WAIST: 16, HIP: 16 },
  HOODIE: { CHEST: 18, WAIST: 20, HIP: 20 },
  JACKET: { CHEST: 20, WAIST: 22, HIP: 22 },
  COAT: { CHEST: 25, WAIST: 27, HIP: 27 },
  DRESS: { CHEST: 10, WAIST: 10, HIP: 12 },
  PANTS: { WAIST: 2, HIP: 6 },
  SHORTS: { WAIST: 2, HIP: 6 },
  SKIRT: { WAIST: 2, HIP: 6 },
}

export const FIT_PREFERENCES = ["SNUG", "TRUE_TO_SIZE", "RELAXED"] as const
export type FitPreference = (typeof FIT_PREFERENCES)[number]

export const FIT_PREFERENCE_LABELS: Record<FitPreference, string> = {
  SNUG: "SNUG",
  TRUE_TO_SIZE: "TRUE TO SIZE",
  RELAXED: "RELAXED",
}

// The same three in running prose. "true-to-size" takes hyphens as an
// adjective, and the button label can't carry them without looking odd.
const FIT_PREFERENCE_PROSE: Record<FitPreference, string> = {
  SNUG: "snug",
  TRUE_TO_SIZE: "true-to-size",
  RELAXED: "relaxed",
}

// Preference shifts the target garment width. Two numbers rather than one,
// because the two kinds of chart leave very different room for preference:
//
//  - A GARMENT chart states the garment's own width, so a preference is a
//    direct instruction about how wide you want it — a full size's worth.
//  - A BODY chart ("to fit chest 97-102") already encodes the brand's own
//    idea of ease. Overriding that by six centimetres would be second-guessing
//    the pattern cutter; all a preference should do is break ties toward the
//    smaller or larger size.
const PREF_SHIFT_GARMENT: Record<FitPreference, number> = {
  SNUG: -6,
  TRUE_TO_SIZE: 0,
  RELAXED: 8,
}
const PREF_SHIFT_BODY: Record<FitPreference, number> = {
  SNUG: -2,
  TRUE_TO_SIZE: 0,
  RELAXED: 3,
}

// A top's body length as a fraction of the wearer's height. Between SHORT and
// LONG reads as a regular length; outside it the garment is cut short or long,
// which is usually a style rather than a mistake.
//
// CROPPED is one half-band below SHORT (0.35 − 0.04), so the two short
// verdicts divide that space evenly rather than one of them being an
// afterthought. At 5'9" the ladder falls at 21.4", 24.2" and 29.7".
const LENGTH_CROPPED_FRACTION = 0.31
const LENGTH_SHORT_FRACTION = 0.35
const LENGTH_LONG_FRACTION = 0.43

// How far the chosen size may sit from the target before it stops being
// called a good fit. 3cm is roughly the width of a seam allowance either
// side — below that, nobody can tell.
export const TOLERANCE_CM = 3

// What a size label normally means, as a body chest/bust circumference in cm.
// Used only to answer "does this brand run small?" — a question about the
// chart, independent of whose body is being measured against it.
const STANDARD_RUN: Record<"MENS" | "WOMENS", Record<string, number>> = {
  MENS: { XXS: 81, XS: 86, S: 91, M: 97, L: 104, XL: 112, XXL: 120, XXXL: 128 },
  WOMENS: { XXS: 74, XS: 79, S: 84, M: 89, L: 96, XL: 104, XXL: 112, XXXL: 120 },
}

export const IN_TO_CM = 2.54

export function inToCm(value: number): number {
  return value * IN_TO_CM
}

export function cmToIn(value: number): number {
  return value / IN_TO_CM
}

// Rounded to one decimal so stored values stay readable, and so a chart read
// in inches doesn't produce figures like 96.52000000000001.
export function roundCm(value: number): number {
  return Math.round(value * 10) / 10
}

// "2XL" and "XXL" are the same size; "M/L" is neither. Normalizing lets the
// run comparison match labels across brands without matching nonsense.
export function normalizeSizeLabel(label: string): string {
  const cleaned = label.trim().toUpperCase().replace(/\s+/g, "")
  const multiple = cleaned.match(/^([2-5])X(L|S)$/)
  if (multiple) {
    return "X".repeat(Number(multiple[1])) + multiple[2]
  }
  return cleaned
}

// ---------------------------------------------------------------------------
// Estimating body measurements from height, weight and sex
// ---------------------------------------------------------------------------
//
// Asking for height, weight and sex is asking for what people actually know.
// Almost nobody has a tape measure to hand, and a feature that refuses to
// answer without one is a feature nobody uses.
//
// So the missing circumferences are estimated with the linear fits below.
// They are honest about what they are: fitted by hand against four reference
// builds per sex, accurate to roughly 3cm across the middle of the range, and
// progressively worse toward the extremes. Three consequences follow, and all
// three are implemented rather than just noted:
//
//  1. A measurement the person actually entered ALWAYS wins. The estimate is
//     only consulted for fields left blank (see resolveBody).
//  2. Any recommendation whose driving measurement was estimated is reported
//     at MEDIUM confidence at best, never HIGH.
//  3. The UI is told which fields were estimated (estimatedFields) so it can
//     mark them and invite a real measurement.
//
// Deliberately no model call here. A model would produce a number of the same
// quality with no way to check it, no reproducibility, a per-view cost, and
// nothing to test. A documented formula can be read, argued with, and —
// unlike a model's guess — gives the same answer twice.

type Sex = "MALE" | "FEMALE"

const ESTIMATE_COEFFICIENTS: Record<Sex, Record<"CHEST" | "WAIST" | "HIP", [number, number, number]>> = {
  // [height coefficient, weight coefficient, intercept]
  MALE: {
    CHEST: [0.3, 0.55, 3],
    WAIST: [0.25, 0.68, -10.3],
    HIP: [0.33, 0.45, 6.75],
  },
  FEMALE: {
    CHEST: [0.25, 0.62, 9.55],
    WAIST: [0.15, 0.8, -1.75],
    HIP: [0.25, 0.72, 11.55],
  },
}

// Lengths scale with height far more cleanly than circumferences scale with
// weight, so these are simple proportions of stature.
const HEIGHT_FRACTIONS: Record<"INSEAM" | "SHOULDER" | "SLEEVE", number> = {
  INSEAM: 0.45,
  SHOULDER: 0.25,
  SLEEVE: 0.355,
}

// Plausibility clamps. A 300kg weight typed by accident should produce a
// refusal to go past the end of the range, not a 260cm chest.
const PLAUSIBLE_CM: Record<MeasurementName, [number, number]> = {
  CHEST: [60, 180],
  WAIST: [45, 180],
  HIP: [60, 190],
  INSEAM: [50, 110],
  SHOULDER: [30, 70],
  SLEEVE: [40, 105],
  SLEEVE_CB: [50, 130],
  LENGTH: [30, 160],
}

export function isPlausible(name: MeasurementName, cm: number): boolean {
  const [low, high] = PLAUSIBLE_CM[name]
  return Number.isFinite(cm) && cm >= low && cm <= high
}

// Separate, wider bounds for figures read off a CHART, because a garment is
// not a body. An oversized hoodie can measure 190cm around the chest without
// anything being wrong, and the body ranges above would have thrown that away
// as a misread. Only genuinely impossible numbers are rejected here.
const CHART_PLAUSIBLE_CM: Record<MeasurementName, [number, number]> = {
  // 210cm is 83 inches. The widest real garment seen here is an oversized
  // hoodie at 189. The old ceiling of 240 was high enough to let a
  // double-doubled 94-inch chest through as plausible, which is how one
  // reached the screen.
  CHEST: [55, 210],
  WAIST: [40, 210],
  HIP: [55, 210],
  INSEAM: [40, 130],
  SHOULDER: [25, 100],
  SLEEVE: [30, 120],
  SLEEVE_CB: [50, 130],
  LENGTH: [30, 170],
}

export function isChartPlausible(name: MeasurementName, cm: number): boolean {
  const [low, high] = CHART_PLAUSIBLE_CM[name]
  return Number.isFinite(cm) && cm >= low && cm <= high
}

// Headers that mean the printed number is half a circumference. "WIDTH" on its
// own belongs here: a garment's width laid flat is half its circumference, and
// it is the single most common way a chart states a chest. This only ever
// applies to CHEST/WAIST/HIP, so "shoulder width" — which maps to SHOULDER —
// is never caught by it.
const HALF_MEASURE_HEADER = /1\/2|½|half|pit|armpit|width|across/i

// Normalises one COLUMN of a size chart — every size's figure for a single
// measurement — onto a consistent scale.
//
// Column-wide rather than value-by-value, because the two mistakes this has to
// survive are both properties of the column:
//
//  1. The chart prints half-measures. "1/2 chest", "pit to pit", or just
//     "width" is half a circumference, and reading it as a whole one makes
//     every size on the chart look two sizes smaller than it is. A column is
//     all half-measures or none, so this is one decision for the column.
//
//  2. The model normalises some rows and not others. Told plainly not to
//     double anything, a real read still came back with [47, 25, 26.5, 29,
//     29.5] for a pit-to-pit column: it doubled the first row and left the
//     rest. Doubling that column then produced a 94-inch chest sitting next to
//     a 50-inch one. Judging each value on its own could never catch that —
//     47 is a perfectly believable chest. Judging it against its own column
//     makes it obvious, because adjacent sizes differ by a few per cent and
//     never by a factor of two.
//
// So: repair any row that sits nearer twice the column's median than the
// median itself, THEN make the half-or-full decision once, for all of them.
export function normalizeChartColumn(
  name: MeasurementName,
  values: number[],
  printedAs?: string
): { values: number[]; doubled: boolean; repaired: number } {
  if (values.length === 0 || !CIRCUMFERENCES.has(name)) {
    return { values, doubled: false, repaired: 0 }
  }

  const median = (list: number[]): number => {
    const sorted = [...list].sort((a, b) => a - b)
    const mid = sorted.length / 2
    return sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2
  }

  // Needs at least three rows to be safe: with two, the median sits halfway
  // between them and a genuine pair of sizes could be "repaired" into
  // nonsense. Charts with two sizes are rare and lose nothing by being left
  // alone.
  let repaired = 0
  let working = values
  if (values.length >= 3) {
    const centre = median(values)
    working = values.map((value) => {
      const nearerDoubled = Math.abs(value - centre * 2) < Math.abs(value - centre)
      if (!nearerDoubled) return value
      repaired++
      return roundCm(value / 2)
    })
  }

  // Below this, no adult garment's full circumference is real: a 70cm "chest"
  // is a 27-inch band, narrower than the body it would have to go round. So a
  // column that small is printed in half-measures even when its heading says
  // nothing.
  const TOO_SMALL_FOR_A_FULL_CIRCUMFERENCE = 70
  const looksHalf =
    HALF_MEASURE_HEADER.test(printedAs ?? "") ||
    median(working) < TOO_SMALL_FOR_A_FULL_CIRCUMFERENCE
  if (!looksHalf) return { values: working, doubled: false, repaired }

  const doubled = working.map((value) => roundCm(value * 2))
  // Refusing to double into nonsense is the last line of defence: if every row
  // came back pre-doubled, so the repair pass found no outlier to correct,
  // doubling again overflows the plausible range and the column is kept as it
  // was.
  if (!doubled.every((value) => isChartPlausible(name, value))) {
    return { values: working, doubled: false, repaired }
  }
  return { values: doubled, doubled: true, repaired }
}

function clamp(name: MeasurementName, cm: number): number {
  const [low, high] = PLAUSIBLE_CM[name]
  return roundCm(Math.min(high, Math.max(low, cm)))
}

export function estimateBody(
  heightCm: number,
  weightKg: number,
  sex: Sex
): Partial<Record<MeasurementName, number>> {
  const coefficients = ESTIMATE_COEFFICIENTS[sex]
  const out: Partial<Record<MeasurementName, number>> = {}
  for (const key of ["CHEST", "WAIST", "HIP"] as const) {
    const [h, w, c] = coefficients[key]
    out[key] = clamp(key, h * heightCm + w * weightKg + c)
  }
  for (const key of ["INSEAM", "SHOULDER", "SLEEVE"] as const) {
    out[key] = clamp(key, HEIGHT_FRACTIONS[key] * heightCm)
  }
  return out
}

export type BodyProfileInput = {
  heightCm?: number | null
  weightKg?: number | null
  sex?: string | null
  chestCm?: number | null
  waistCm?: number | null
  hipCm?: number | null
  inseamCm?: number | null
  shoulderCm?: number | null
  sleeveCm?: number | null
  fitPreference?: string | null
}

export type ResolvedBody = {
  values: Partial<Record<MeasurementName, number>>
  // Names whose value came from the formula above rather than from the person.
  estimated: MeasurementName[]
  sex: Sex | null
  heightCm: number | null
  fitPreference: FitPreference
}

// Merges what the person typed with what can be inferred, entered values
// winning every time. The returned `estimated` list is what makes the
// difference visible downstream rather than quietly smoothed over.
export function resolveBody(profile: BodyProfileInput | null | undefined): ResolvedBody {
  const measured: Partial<Record<MeasurementName, number>> = {}
  const entries: [MeasurementName, number | null | undefined][] = [
    ["CHEST", profile?.chestCm],
    ["WAIST", profile?.waistCm],
    ["HIP", profile?.hipCm],
    ["INSEAM", profile?.inseamCm],
    ["SHOULDER", profile?.shoulderCm],
    ["SLEEVE", profile?.sleeveCm],
  ]
  for (const [name, value] of entries) {
    if (typeof value === "number" && isPlausible(name, value)) {
      measured[name] = roundCm(value)
    }
  }

  const sex = profile?.sex === "MALE" || profile?.sex === "FEMALE" ? (profile.sex as Sex) : null
  const heightCm = typeof profile?.heightCm === "number" ? profile.heightCm : null
  const weightKg = typeof profile?.weightKg === "number" ? profile.weightKg : null

  const preference = FIT_PREFERENCES.includes(profile?.fitPreference as FitPreference)
    ? (profile!.fitPreference as FitPreference)
    : "TRUE_TO_SIZE"

  // Estimation needs all three inputs. With any of them missing, whatever was
  // measured is all there is — which is correct, and the caller reports the
  // gap rather than inventing a figure from two thirds of the information.
  if (heightCm === null || weightKg === null || sex === null) {
    return { values: measured, estimated: [], sex, heightCm, fitPreference: preference }
  }

  const guessed = estimateBody(heightCm, weightKg, sex)
  const values: Partial<Record<MeasurementName, number>> = { ...guessed, ...measured }
  const estimated = (Object.keys(guessed) as MeasurementName[]).filter(
    (name) => measured[name] === undefined
  )
  return { values, estimated, sex, heightCm, fitPreference: preference }
}

// ---------------------------------------------------------------------------
// Picking a size
// ---------------------------------------------------------------------------

export type ChartMeasurement = { name: string; value: number; printedAs?: string }
export type ChartSize = { label: string; measurements: ChartMeasurement[] }

/** How one size on the chart — any size, not just the recommended one —
 *  would sit on you. One per row the chart lists.
 *
 *  Each is described against your own measurements and nothing else. An
 *  earlier version described them against the recommended size ("3 inches
 *  roomier than S"), which made every row a question about a different row:
 *  to work out whether L suits you, you first had to remember what S was. */
export type SizeNote = {
  label: string
  note: string
}

export type FitDetail = {
  // Typed as the canonical union rather than `string` so the UI can check a
  // detail against estimatedFields without a cast.
  name: MeasurementName
  yours?: number
  chart?: number
  note: string
  // Two or three words for the measurements that have no figure of yours to
  // sit beside — a length judged against your height, a sleeve measured from
  // somewhere your own tape never goes. The layout puts a number on each side
  // of a slash, and these fill the empty side.
  status?: string
}

export type FitResult =
  | { status: "NEEDS_CHART"; reason: string }
  | { status: "NEEDS_PROFILE"; reason: string }
  | {
      status: "OK"
      recommendedSize: string
      // One short phrase, the line the layout leads with. `summary` below is
      // the same answer at length, kept for the explanation panel — a verdict
      // you read at a glance and a verdict you read to check the reasoning
      // want different sentences, and deriving the short one from the long
      // one in the UI would mean parsing prose.
      headline: string
      // "Based on your estimated 39.6" chest." — names the single number the
      // whole recommendation turns on, and whether it was measured or guessed.
      basisLine: string
      // OVERSIZED and FITTED only ever appear when the chart's own labels
      // drove the pick: the garment sits well away from a regular fit because
      // that is how it is cut, which is a different statement from LOOSE or
      // SNUG, where it simply doesn't fit well.
      verdict: "GOOD FIT" | "SNUG" | "LOOSE" | "OVERSIZED" | "FITTED"
      summary: string
      driver: MeasurementName
      driverTargetCm: number
      driverChartCm: number
      deltaCm: number
      details: FitDetail[]
      // Every size the chart lists, described. The recommended one carries the
      // headline; the rest are described against it, so picking a different
      // row tells you what you would actually be getting instead.
      sizeNotes: SizeNote[]
      alternateSize: string | null
      alternateReason: string | null
      sizingBias: string | null
      confidence: "HIGH" | "MEDIUM" | "LOW"
      estimatedFields: MeasurementName[]
      atChartEdge: "SMALLEST" | "LARGEST" | null
      warnings: string[]
    }

function measurementOf(size: ChartSize, name: MeasurementName): ChartMeasurement | undefined {
  return size.measurements.find((m) => m.name === name)
}

// Absolute figures and gaps go through the same formatter, so a single
// sentence can't end up mixing units ("3.1" narrower than your 97cm target").
function formatLength(cm: number, unitsImperial: boolean): string {
  return unitsImperial ? `${(cm / IN_TO_CM).toFixed(1)}"` : `${roundCm(cm)}cm`
}

function describeGap(gapCm: number, unitsImperial: boolean): string {
  return formatLength(Math.abs(gapCm), unitsImperial)
}

export type FitInput = {
  garmentType: string
  measurementBasis?: string | null
  sizeRun?: string | null
  sizes?: ChartSize[] | null
  profile: BodyProfileInput | null | undefined
  // Display only — decides whether gaps are worded in inches or centimetres.
  unitsImperial?: boolean
}

// What the chart's own labels imply, ignoring its measurements entirely: a
// brand that calls something a medium means it for a medium body.
//
// This is the second opinion that matters for anything cut deliberately
// outside a normal run. Ease arithmetic assumes a hoodie carries about 18cm
// more than your chest; an oversized hoodie carries 60, and arithmetic alone
// concludes that nothing on the chart fits and you should buy the largest
// size — which is the opposite of right. The brand already decided how much
// room its medium has, and on a chart like that its decision beats the
// convention.
function labelledSizeFor<T extends { size: ChartSize }>(
  run: "MENS" | "WOMENS",
  bodyChestCm: number,
  candidates: T[]
): T | null {
  const standard = STANDARD_RUN[run]
  let best: { entry: T; expected: number } | null = null
  for (const entry of candidates) {
    const expected = standard[normalizeSizeLabel(entry.size.label)]
    if (expected === undefined) continue
    const gap = Math.abs(expected - bodyChestCm)
    const bestGap = best ? Math.abs(best.expected - bodyChestCm) : Infinity
    // A tie goes to the SMALLER label here, the opposite of the tie rule on
    // raw measurements below. That rule exists because a garment 3cm too
    // narrow is unwearable; this one is about which size a brand would call
    // you, and the brand's own ease is already inside the garment, so the
    // boundary case is the closer fit rather than the roomier one.
    if (best === null || gap < bestGap || (gap === bestGap && expected < best.expected)) {
      best = { entry, expected }
    }
  }
  return best ? best.entry : null
}

// A chart whose ease sits this far from a standard run is cut that way on
// purpose. Below it, a difference is just brand variation and the measurements
// stay in charge.
//
// 20cm — roughly two full size steps — and not less, because three different
// things push this number away from zero and only one of them is a design
// decision:
//
//   · brand variation, worth a few centimetres either way;
//   · the ease table in this file being an approximation, which is most of
//     another few;
//   · a garment genuinely cut oversized or cropped, which is worth tens.
//
// At a threshold of 8cm the first two were enough to trigger it. Reading an
// ordinary hoodie chart as a COAT — so comparing it against 25cm of expected
// ease instead of 18 — produced a bias of −11cm and handed the pick to the
// labels, which then recommended a coat 10cm too narrow to close. The ease
// table being wrong for a chart is not evidence that the chart is unusual.
// The Yeezy hoodie that prompted all this sits at +48cm.
const BIAS_IS_DELIBERATE_CM = 20

export function assessFit(input: FitInput): FitResult {
  const garmentType = (GARMENT_TYPES as readonly string[]).includes(input.garmentType)
    ? (input.garmentType as GarmentType)
    : null
  if (!garmentType) {
    return { status: "NEEDS_CHART", reason: "This chart has no garment type set." }
  }

  const sizes = (input.sizes ?? []).filter((s) => s && typeof s.label === "string")
  if (sizes.length === 0) {
    return { status: "NEEDS_CHART", reason: "This chart hasn't been read yet." }
  }

  const basis = input.measurementBasis === "BODY" ? "BODY" : "GARMENT"
  const body = resolveBody(input.profile)
  const driver = DRIVER[garmentType]
  const yours = body.values[driver]

  if (yours === undefined) {
    const needs = driver === "CHEST" ? "chest" : "waist"
    return {
      status: "NEEDS_PROFILE",
      reason: `Add your height, weight and sex — or your ${needs} measurement — to size this.`,
    }
  }

  const unitsImperial = input.unitsImperial ?? false
  const warnings: string[] = []

  // A men's chart read against a woman's measurements (or the reverse) will
  // produce a number, and that number will be wrong in a way the arithmetic
  // cannot see. Flagging it is the only honest option.
  if (
    (input.sizeRun === "MENS" && body.sex === "FEMALE") ||
    (input.sizeRun === "WOMENS" && body.sex === "MALE")
  ) {
    warnings.push(
      `This is a ${input.sizeRun === "MENS" ? "men's" : "women's"} size run, which isn't cut for your measurements — treat the recommendation as approximate.`
    )
  }

  if (input.sizeRun === "UNISEX" && body.sex === "FEMALE") {
    warnings.push(
      "Unisex sizing follows men's proportions, so these labels run large on a women's frame — sizing down is normal here."
    )
  }

  const ease = basis === "GARMENT" ? EASE_BY_MEASUREMENT[garmentType][driver] ?? 0 : 0
  const shift =
    basis === "GARMENT"
      ? PREF_SHIFT_GARMENT[body.fitPreference]
      : PREF_SHIFT_BODY[body.fitPreference]
  const target = roundCm(yours + ease + shift)

  // Candidates are the sizes that actually list the driving measurement. A
  // chart row with only a length on it cannot be chosen on chest, and
  // silently treating its missing chest as zero would always pick it.
  const candidates = sizes
    .map((size, index) => ({ size, index, value: measurementOf(size, driver)?.value }))
    .filter((c): c is { size: ChartSize; index: number; value: number } => typeof c.value === "number")

  if (candidates.length === 0) {
    return {
      status: "NEEDS_CHART",
      reason: `This chart has no ${driver.toLowerCase()} column, which is the measurement this garment is sized on.`,
    }
  }

  // --- how this chart's labels compare to a standard run ---
  // Computed before anything is picked, because a chart that runs far outside
  // a normal run changes which method should do the picking at all.
  let sizingBias: string | null = null
  let biasMean: number | null = null
  let labelMatches = 0
  // A UNISEX chart is measured against the men's run, whoever is wearing it.
  // That isn't an oversight: unisex sizing follows men's proportions by
  // convention, so a unisex M is cut for a man's medium chest. Checking a
  // woman's bust against the women's run here would tell her the unisex M is
  // her size when it is really two sizes too big — which is also why the
  // warning below exists.
  const run =
    input.sizeRun === "WOMENS"
      ? "WOMENS"
      : input.sizeRun === "MENS" || input.sizeRun === "UNISEX"
        ? "MENS"
        : null
  // Chest only: STANDARD_RUN publishes chest/bust figures, and there is no
  // comparable convention for what waist a trouser size "should" be — waist
  // sizes are usually printed as the measurement itself.
  if (run && driver === "CHEST") {
    const standard = STANDARD_RUN[run]
    const deltas: number[] = []
    for (const candidate of candidates) {
      const expected = standard[normalizeSizeLabel(candidate.size.label)]
      if (expected === undefined) continue
      labelMatches++
      const impliedBody =
        basis === "GARMENT"
          ? candidate.value - (EASE_BY_MEASUREMENT[garmentType][driver] ?? 0)
          : candidate.value
      deltas.push(impliedBody - expected)
    }
    if (deltas.length >= 2) {
      biasMean = deltas.reduce((sum, d) => sum + d, 0) / deltas.length
      const runWord = run === "MENS" ? "men's" : "women's"
      // The short tag the layout shows. The magnitude behind it survives in
      // `summary`, which the explanation panel carries.
      if (biasMean <= -4) sizingBias = "This style runs small."
      else if (biasMean >= 4) sizingBias = "This style runs large."
      else sizingBias = "Sizes match a standard run."
      void runWord
    }
  }

  // --- the pick ---
  // Closest to target wins. Ties go to the roomier size: being 3cm too big is
  // wearable and being 3cm too small is not, so a coin-flip should fall on
  // the forgiving side.
  let best = candidates[0]
  for (const candidate of candidates.slice(1)) {
    const bestGap = Math.abs(best.value - target)
    const gap = Math.abs(candidate.value - target)
    if (gap < bestGap || (gap === bestGap && candidate.value > best.value)) {
      best = candidate
    }
  }

  // …unless the chart is cut far outside a normal run, in which case its own
  // labels are the better guide and the width arithmetic becomes the footnote.
  let pickedByLabel = false
  let byMeasurementLabel: string | null = null
  if (run && biasMean !== null && Math.abs(biasMean) >= BIAS_IS_DELIBERATE_CM && labelMatches >= 2) {
    const byLabel = labelledSizeFor(run, yours, candidates)
    if (byLabel && byLabel.index !== best.index) {
      byMeasurementLabel = best.size.label
      best = byLabel
      pickedByLabel = true
    }
  }

  const delta = roundCm(best.value - target)
  const verdict =
    Math.abs(delta) <= TOLERANCE_CM
      ? "GOOD FIT"
      : pickedByLabel
        ? delta > 0
          ? "OVERSIZED"
          : "FITTED"
        : delta < 0
          ? "SNUG"
          : "LOOSE"

  // Ordered by the driving measurement rather than by the order the chart was
  // read in, so "the smallest size" means the narrowest size even if the
  // chart printed its columns right to left.
  const byValue = [...candidates].sort((a, b) => a.value - b.value)
  const isSmallest = byValue[0].index === best.index
  const isLargest = byValue[byValue.length - 1].index === best.index
  let atChartEdge: "SMALLEST" | "LARGEST" | null = null
  if (!pickedByLabel && verdict === "LOOSE" && isSmallest) atChartEdge = "SMALLEST"
  if (!pickedByLabel && verdict === "SNUG" && isLargest) atChartEdge = "LARGEST"

  // The alternative worth naming. On a label-driven pick that's whatever the
  // measurements alone would have chosen; otherwise it's the neighbour in the
  // direction of the residual gap, suppressed at the edges where there is no
  // neighbour to suggest.
  let alternateSize: string | null = null
  let alternateReason: string | null = null
  const position = byValue.findIndex((c) => c.index === best.index)
  if (pickedByLabel && byMeasurementLabel) {
    alternateSize = byMeasurementLabel
    alternateReason = `Want it to sit like a regular ${GARMENT_LABELS[garmentType].toLowerCase()}? Choose ${byMeasurementLabel}.`
  } else if (delta < 0 && position < byValue.length - 1) {
    const up = byValue[position + 1]
    alternateSize = up.size.label
    alternateReason = `Prefer more room? Choose ${up.size.label} for layering.`
  } else if (delta > 0 && position > 0) {
    const down = byValue[position - 1]
    alternateSize = down.size.label
    alternateReason = `Want it trimmer? Choose ${down.size.label}.`
  }

  // --- per-measurement breakdown for the chosen size ---
  const details: FitDetail[] = []
  const chosen = best.size
  for (const name of CANONICAL_MEASUREMENTS) {
    const chartMeasurement = measurementOf(chosen, name)
    if (!chartMeasurement) continue
    const chartValue = roundCm(chartMeasurement.value)

    if (name === driver) {
      // Worded differently on a label-driven pick. "17 inches over your
      // target" is true but reads as a fault, when the summary has just
      // finished explaining that the extra room is the whole design.
      const note =
        Math.abs(delta) <= TOLERANCE_CM
          ? "On target."
          : pickedByLabel
            ? `${describeGap(delta, unitsImperial)} ${delta > 0 ? "more room" : "less room"} than a regular ${GARMENT_LABELS[garmentType].toLowerCase()} — that's the cut.`
            : delta < 0
              ? `${describeGap(delta, unitsImperial)} under your target of ${formatLength(target, unitsImperial)}.`
              : `${describeGap(delta, unitsImperial)} over your target of ${formatLength(target, unitsImperial)}.`
      details.push({ name, yours, chart: chartValue, note })
      continue
    }

    if (name === "SLEEVE_CB") {
      // Reported, never judged. This figure runs from the centre back seam, so
      // it carries half the shoulders with it and is longer than a
      // shoulder-to-wrist sleeve by most of a shoulder width — more again on a
      // dropped shoulder. Comparing it to a body sleeve measurement produced a
      // headline like "15.7 inches longer than ideal", which was alarming,
      // confident, and meaningless.
      details.push({
        name,
        chart: chartValue,
        note: "Measured from the centre back, so there's no body figure to compare it to.",
        status: "FROM CENTRE BACK",
      })
      continue
    }

    if (name === "LENGTH") {
      // A length has no body measurement to compare against, so it is judged
      // against stature instead. This is the check that catches the thing a
      // chest-only comparison never will — a tall person being handed a size
      // that fits across the chest and stops above the waistband.
      //
      // Two verdicts on the short side rather than one blunt "RUNS SHORT",
      // because most garments that land there are cut that way on purpose and
      // naming them as a fault is simply wrong. Same reasoning as OVERSIZED
      // sitting alongside LOOSE further up.
      if (body.heightCm) {
        const cropped = roundCm(body.heightCm * LENGTH_CROPPED_FRACTION)
        const low = roundCm(body.heightCm * LENGTH_SHORT_FRACTION)
        const high = roundCm(body.heightCm * LENGTH_LONG_FRACTION)
        const range = `${formatLength(low, unitsImperial)}-${formatLength(high, unitsImperial)}`

        let status: string
        let note: string
        if (chartValue < cropped) {
          status = "CROPPED"
          note = `Cropped — it'll sit well above your waist. A regular length on you is ${range}.`
        } else if (chartValue < low) {
          status = "SLIGHTLY CROPPED"
          note = `A little shorter than regular on you, but not by much — a regular length is ${range}.`
        } else if (chartValue > high) {
          status = "RUNS LONG"
          note = `Long for your height — a regular length is ${range}.`
        } else {
          status = "REGULAR LENGTH"
          note = `Normal for your height (${range}).`
        }

        details.push({ name, chart: chartValue, note, status })
      } else {
        details.push({
          name,
          chart: chartValue,
          note: "Add your height to judge this.",
          status: "NEEDS YOUR HEIGHT",
        })
      }
      continue
    }

    const yourValue = body.values[name]
    if (yourValue === undefined) {
      details.push({
        name,
        chart: chartValue,
        note: "No measurement of yours to compare.",
        status: "NO COMPARISON",
      })
      continue
    }

    const secondaryEase =
      basis === "GARMENT" && CIRCUMFERENCES.has(name)
        ? EASE_BY_MEASUREMENT[garmentType][name] ?? 0
        : 0
    const secondaryTarget = roundCm(yourValue + secondaryEase)
    const secondaryDelta = roundCm(chartValue - secondaryTarget)
    const [under, over] = CIRCUMFERENCES.has(name)
      ? ["tighter", "roomier"]
      : ["shorter", "longer"]
    details.push({
      name,
      yours: yourValue,
      chart: chartValue,
      note:
        Math.abs(secondaryDelta) <= TOLERANCE_CM
          ? "On target."
          : secondaryDelta < 0
            ? `${describeGap(secondaryDelta, unitsImperial)} ${under} than ideal.`
            : `${describeGap(secondaryDelta, unitsImperial)} ${over} than ideal.`,
    })
  }

  // Confidence is about the input, not the arithmetic. The arithmetic is
  // exact; what varies is whether the number it was given was measured or
  // guessed from height and weight.
  const driverEstimated = body.estimated.includes(driver)
  const confidence: "HIGH" | "MEDIUM" | "LOW" = driverEstimated
    ? warnings.length > 0
      ? "LOW"
      : "MEDIUM"
    : warnings.length > 0
      ? "MEDIUM"
      : "HIGH"

  // --- the headline, and the number it rests on ---
  // One short phrase. The long `summary` built below says the same thing with
  // the arithmetic shown; this is what you read first.
  let headline: string
  if (pickedByLabel && biasMean !== null) {
    headline =
      biasMean > 0
        ? "Cut oversized — this is how the piece is meant to sit."
        : "Cut close — this is how the piece is meant to sit."
  } else if (verdict === "GOOD FIT") {
    const room = delta > 1 ? ", with room to move" : delta < -1 ? ", cut close" : ""
    headline = `A ${FIT_PREFERENCE_PROSE[body.fitPreference]} fit${room}.`
  } else if (atChartEdge === "LARGEST") {
    headline = "Even the largest size runs snug on you."
  } else if (atChartEdge === "SMALLEST") {
    headline = "Even the smallest size runs loose on you."
  } else if (verdict === "SNUG") {
    headline = "The closest size, though it will sit snug."
  } else {
    headline = "The closest size, though it will sit loose."
  }

  const basisLine = `Based on your ${driverEstimated ? "estimated" : "measured"} ${formatLength(yours, unitsImperial)} ${driver.toLowerCase()}.`

  // --- what each size would be like ---
  // Every row is measured against your body and your fit preference, never
  // against another row. That keeps each line answerable on its own, and it
  // means the lines don't all shift meaning when the recommendation moves.
  //
  // The closing phrase is deliberately descriptive rather than a verdict —
  // "20 inches looser than a true-to-size fit", not "too big". On a piece cut
  // oversized on purpose that statement is both true and useful, where a
  // verdict would contradict the headline sitting above it.
  const preference = FIT_PREFERENCE_PROSE[body.fitPreference]
  const sizeNotes: SizeNote[] = candidates.map((candidate) => {
    const value = candidate.value
    const gapToTarget = roundCm(value - target)
    const room = roundCm(value - yours)

    const lead =
      basis === "GARMENT"
        ? room >= 0
          ? `${formatLength(room, unitsImperial)} of room over your ${formatLength(yours, unitsImperial)} ${driver.toLowerCase()}`
          : `${describeGap(room, unitsImperial)} narrower than your ${formatLength(yours, unitsImperial)} ${driver.toLowerCase()}`
        : `Cut for a ${formatLength(value, unitsImperial)} ${driver.toLowerCase()}, against your ${formatLength(yours, unitsImperial)}`

    const fitPhrase =
      Math.abs(gapToTarget) <= TOLERANCE_CM
        ? `about right for a ${preference} fit`
        : `${describeGap(gapToTarget, unitsImperial)} ${gapToTarget > 0 ? "looser" : "tighter"} than a ${preference} fit`

    return { label: candidate.size.label, note: `${lead} — ${fitPhrase}.` }
  })

  // --- summary ---
  const sentences: string[] = []
  if (pickedByLabel && biasMean !== null && run) {
    const runWord = run === "MENS" ? "men's" : "women's"
    const wider = biasMean > 0
    sentences.push(`Size ${chosen.label}.`)
    sentences.push(
      `This chart runs about ${describeGap(biasMean, unitsImperial)} ${wider ? "wider" : "narrower"} than a standard ${runWord} run at every size, so it's cut ${wider ? "oversized" : "small"} on purpose — which makes the brand's own labels a better guide than the width, and by those your ${formatLength(yours, unitsImperial)} chest is ${chosen.label}.`
    )
  } else if (verdict === "GOOD FIT") {
    sentences.push(`Size ${chosen.label} fits.`)
  } else if (atChartEdge === "LARGEST") {
    sentences.push(
      `${chosen.label} is the largest size on this chart and still ${describeGap(delta, unitsImperial)} narrower than your target.`
    )
  } else if (atChartEdge === "SMALLEST") {
    sentences.push(
      `${chosen.label} is the smallest size on this chart and still ${describeGap(delta, unitsImperial)} wider than your target.`
    )
  } else {
    sentences.push(
      `Size ${chosen.label} is the closest, ${describeGap(delta, unitsImperial)} ${delta < 0 ? "narrower" : "wider"} than your target.`
    )
  }

  if (!pickedByLabel) {
    sentences.push(
      basis === "GARMENT"
        ? `Its ${driver.toLowerCase()} measures ${formatLength(best.value, unitsImperial)} flat; a ${FIT_PREFERENCE_PROSE[body.fitPreference]} fit over your ${formatLength(yours, unitsImperial)} ${driver.toLowerCase()} wants about ${formatLength(target, unitsImperial)}.`
        : `The chart puts ${chosen.label} at a ${driver.toLowerCase()} of ${formatLength(best.value, unitsImperial)}, against your ${formatLength(yours, unitsImperial)}.`
    )
  }

  if (driverEstimated) {
    sentences.push(
      `Your ${driver.toLowerCase()} is estimated from your height and weight — measure it for a firmer answer.`
    )
  }

  return {
    status: "OK",
    recommendedSize: chosen.label,
    headline,
    basisLine,
    verdict,
    summary: sentences.join(" "),
    driver,
    driverTargetCm: target,
    driverChartCm: roundCm(best.value),
    deltaCm: delta,
    details,
    sizeNotes,
    alternateSize,
    alternateReason,
    sizingBias,
    confidence,
    estimatedFields: body.estimated,
    atChartEdge,
    warnings,
  }
}
