// Colour clean-up for the closet's photo pipeline: a white-balance correction
// read off the photo's own background, and a light, edge-aware sharpen.
//
// Pure arithmetic on RGBA arrays — no canvas, no DOM, no worker API — so it
// runs unchanged inside app/photoProcessing.worker.ts and can be tested on
// plain arrays. Everything here is free and runs on the device; the optional
// AI clean-up is a separate step (convex/enhance.ts).
//
// The rule both functions follow: never invent anything. White balance only
// moves colours when the photo itself shows what the light was doing, and the
// sharpen only exaggerates contrast that's already there. A step that can't
// tell does nothing, because a closet app reads its colour names off these
// pixels, and a confident wrong correction is worse than none.

// ---------------------------------------------------------------------------
// sRGB <-> linear light
// ---------------------------------------------------------------------------

// White balance is a gain on LIGHT, so it's applied in linear space. Scaling
// the gamma-encoded values by the same factors moves mid-tones by a different
// amount than highlights, which is how a "corrected" photo ends up with
// tinted shadows.
const SRGB_TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

// 4096 steps keeps the round trip within one 8-bit level everywhere; the dark
// end is where a coarser table would show, and it's checked in the tests.
const LINEAR_STEPS = 4096
const LINEAR_TO_SRGB = new Uint8ClampedArray(LINEAR_STEPS + 1)
for (let i = 0; i <= LINEAR_STEPS; i++) {
  const l = i / LINEAR_STEPS
  const c = l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055
  LINEAR_TO_SRGB[i] = Math.round(c * 255)
}

function toSrgb(linear: number): number {
  const clamped = linear <= 0 ? 0 : linear >= 1 ? 1 : linear
  return LINEAR_TO_SRGB[Math.round(clamped * LINEAR_STEPS)]
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// ---------------------------------------------------------------------------
// White balance
// ---------------------------------------------------------------------------

export type WhiteBalance = {
  /** Per-channel gains in linear light, already softened and clamped. */
  gains: [number, number, number]
  /** Mean linear RGB of the surface the estimate was read from. */
  surface: [number, number, number]
  /** How closely the garment shared the surface's tint (1 = exactly). */
  agreement: number
}

export type WhiteBalanceVerdict =
  | { kind: "CORRECT"; balance: WhiteBalance }
  | { kind: "SKIP"; reason: string }

// The outer 6% of the frame. Clothes are photographed with room around them,
// so the edge of the picture is the surface they're lying on or hanging
// against — the one part of the photo that's likely to be a neutral colour
// under the room's light. It also sidesteps having to line the estimate up
// with the cut-out mask: a band round the edge is the same band whichever way
// up the photo is decoded.
const BAND_FRACTION = 0.06

// How much of the measured cast is taken out. The checks below rule out the
// coincidences that were found in testing, but not every one there is, so the
// correction stops short of the full amount: a real cast mostly goes (about
// 70% in the tests), and anything that slips through only nudges the colours.
const STRENGTH = 0.65

// Gains are held inside this range whatever the estimate says. A correction
// that wants more than this is far likelier to be a coloured surface than a
// light, and the clamp turns a bad guess into a small one.
const GAIN_MIN = 0.8
const GAIN_MAX = 1.3

// The surroundings alone can't tell a white sheet under a warm bulb from a
// cream sheet in daylight: the two photograph identically, and in testing,
// "correcting" the cream one turned a grey tee blue by nearly as much as the
// cast it was meant to remove. So the background only RAISES the question,
// and the garment answers it. A coloured light tints everything it falls on,
// clothes included; a cream wall tints nothing but itself. If the piece's
// own low-saturation parts lean the same way as the background, it's the
// light, and it's corrected. If they don't lean — a grey tee that's simply
// grey — the background is just that colour, and nothing moves.
//
// A piece with no low-saturation parts at all (a saturated red shirt) can't
// answer, and is left alone: a mild cast barely changes what a red shirt is
// called, whereas it's exactly the difference between white, cream and beige.
const GARMENT_NEUTRAL_FRACTION = 0.05
// How strongly the piece has to share the background's lean, as a fraction
// of it: 0 is "not at all" (a coloured surface), 1 is "exactly" (a light).
// Under a real cast a neutral piece lands between 0.9 and 1.15. The ceiling
// matters as much as the floor: khaki on a cream wall leans half as far again
// as the wall (1.5), which is the piece's own colour rather than the light's,
// and it's what fooled the first version of this check.
const AGREEMENT_MIN = 0.5
const AGREEMENT_MAX = 1.3

/**
 * Reads the light's colour off the photo and returns gains to neutralise it —
 * or says why it won't.
 *
 * `photo` is the ORIGINAL picture (before background removal), any size; a
 * 256px-wide copy is plenty. `piece` is the cut-out: its opaque pixels are the
 * garment, used to confirm that a tint in the background is the light.
 */
export function estimateWhiteBalance(
  photo: Uint8ClampedArray,
  width: number,
  height: number,
  piece: Uint8ClampedArray
): WhiteBalanceVerdict {
  const data = photo
  const bandX = Math.max(1, Math.round(width * BAND_FRACTION))
  const bandY = Math.max(1, Math.round(height * BAND_FRACTION))

  const samples: { y: number; r: number; g: number; b: number }[] = []
  for (let y = 0; y < height; y++) {
    const inRowBand = y < bandY || y >= height - bandY
    for (let x = 0; x < width; x++) {
      if (!inRowBand && x >= bandX && x < width - bandX) continue
      const i = (y * width + x) * 4
      if (data[i + 3] < 255) continue
      const r = SRGB_TO_LINEAR[data[i]]
      const g = SRGB_TO_LINEAR[data[i + 1]]
      const b = SRGB_TO_LINEAR[data[i + 2]]
      samples.push({ y: luminance(r, g, b), r, g, b })
    }
  }
  if (samples.length < 50) return { kind: "SKIP", reason: "too little background to read" }

  // The bright half of the surface, minus the top 2%: shadows and dark
  // objects say little about the light, and clipped highlights have already
  // lost the very channel ratio being measured.
  samples.sort((a, b) => a.y - b.y)
  const from = Math.floor(samples.length * 0.5)
  const to = Math.max(from + 1, Math.floor(samples.length * 0.98))
  let r = 0
  let g = 0
  let b = 0
  for (let i = from; i < to; i++) {
    r += samples[i].r
    g += samples[i].g
    b += samples[i].b
  }
  const n = to - from
  r /= n
  g /= n
  b /= n
  const surfaceY = luminance(r, g, b)
  const surface: [number, number, number] = [r, g, b]

  if (surfaceY < 0.08) return { kind: "SKIP", reason: "background too dark to judge the light" }

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const chroma = (max - min) / max
  if (chroma < 0.03) return { kind: "SKIP", reason: "already neutral" }
  // Past this, the background is a coloured thing — a wood floor, a blue
  // sheet — not a white thing under a coloured light.
  if (chroma > 0.5) return { kind: "SKIP", reason: "background is a colour, not a cast" }

  // Indoor and outdoor light runs from orange (bulbs) to blue (shade), with
  // green in the middle of the ordering either way. A surface that's pink,
  // purple or green-tinted is far likelier to BE that colour, so it's left
  // alone rather than "corrected" into its opposite. 3% of slack on green.
  const warm = r >= g * 0.97 && g >= b * 0.97
  const cool = b >= g * 0.97 && g >= r * 0.97
  if (!warm && !cool) return { kind: "SKIP", reason: "tint isn't the colour of any light" }

  // --- does the garment lean the same way? ---
  // Chromaticity is each channel over luminance, so (1, 1, 1) is neutral at
  // any brightness and a cast is a direction away from it.
  const lean: [number, number, number] = [r / surfaceY - 1, g / surfaceY - 1, b / surfaceY - 1]
  const leanLength2 = lean[0] ** 2 + lean[1] ** 2 + lean[2] ** 2
  // A garment pixel counts as low-saturation if it's no more coloured than
  // the background plus a margin — a grey tee under the same light as a
  // white sheet is about as tinted as the sheet — and bright enough that its
  // colour isn't mostly sensor noise.
  const saturationCeiling = Math.max(0.25, chroma + 0.15)
  let opaque = 0
  let neutral = 0
  let nr = 0
  let ng = 0
  let nb = 0
  for (let i = 0; i < piece.length; i += 4) {
    if (piece[i + 3] < 250) continue
    opaque++
    const pr = SRGB_TO_LINEAR[piece[i]]
    const pg = SRGB_TO_LINEAR[piece[i + 1]]
    const pb = SRGB_TO_LINEAR[piece[i + 2]]
    const py = luminance(pr, pg, pb)
    if (py < 0.05) continue
    const pmax = Math.max(pr, pg, pb)
    if ((pmax - Math.min(pr, pg, pb)) / pmax > saturationCeiling) continue
    neutral++
    nr += pr / py
    ng += pg / py
    nb += pb / py
  }
  if (opaque === 0 || neutral < opaque * GARMENT_NEUTRAL_FRACTION) {
    return { kind: "SKIP", reason: "nothing neutral on the piece to confirm the light" }
  }
  const pieceLean = [nr / neutral - 1, ng / neutral - 1, nb / neutral - 1]
  const agreement =
    (pieceLean[0] * lean[0] + pieceLean[1] * lean[1] + pieceLean[2] * lean[2]) / leanLength2
  if (agreement < AGREEMENT_MIN || agreement > AGREEMENT_MAX) {
    return { kind: "SKIP", reason: "the piece isn't tinted the way the background is" }
  }

  const gains = [surfaceY / r, surfaceY / g, surfaceY / b].map((full) => {
    const softened = 1 + STRENGTH * (full - 1)
    return Math.min(GAIN_MAX, Math.max(GAIN_MIN, softened))
  }) as [number, number, number]

  return { kind: "CORRECT", balance: { gains, surface, agreement } }
}

/** Applies white-balance gains in place, to every pixel that isn't fully transparent. */
export function applyWhiteBalance(data: Uint8ClampedArray, gains: [number, number, number]): void {
  const [gr, gg, gb] = gains
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    data[i] = toSrgb(SRGB_TO_LINEAR[data[i]] * gr)
    data[i + 1] = toSrgb(SRGB_TO_LINEAR[data[i + 1]] * gg)
    data[i + 2] = toSrgb(SRGB_TO_LINEAR[data[i + 2]] * gb)
  }
}

// ---------------------------------------------------------------------------
// Sharpening
// ---------------------------------------------------------------------------

// A 5-tap binomial blur — close to a Gaussian of radius one pixel. Anything
// wider starts to read as "processed": halos round prints and stitching. It
// needs no normalising constant: dividing by the summed (alpha-weighted)
// weights below does that, pixel by pixel.
const KERNEL = [1, 4, 6, 4, 1]

/**
 * Unsharp mask, in place. Weighted by alpha, so the transparent pixels round a
 * cut-out never take part: a plain blur would mix the garment's edge with the
 * black that canvas stores behind alpha 0, and sharpening against that draws
 * a dark outline round every piece.
 *
 * `threshold` (in 8-bit levels) leaves smooth areas alone, so fabric grain and
 * sensor noise aren't amplified along with real edges.
 */
export function unsharpMask(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount = 0.35,
  threshold = 2
): void {
  // Horizontal pass, premultiplied: r·a, g·a, b·a, a.
  const pass = new Float32Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let pr = 0
      let pg = 0
      let pb = 0
      let pa = 0
      for (let k = -2; k <= 2; k++) {
        const sx = Math.min(width - 1, Math.max(0, x + k))
        const s = (y * width + sx) * 4
        const w = KERNEL[k + 2] * (data[s + 3] / 255)
        pr += w * data[s]
        pg += w * data[s + 1]
        pb += w * data[s + 2]
        pa += w
      }
      const o = (y * width + x) * 4
      pass[o] = pr
      pass[o + 1] = pg
      pass[o + 2] = pb
      pass[o + 3] = pa
    }
  }

  // Vertical pass, then sharpen against the result. Reads only `pass`, so
  // writing into `data` as it goes can't feed back into later pixels.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (data[i + 3] === 0) continue
      let br = 0
      let bg = 0
      let bb = 0
      let ba = 0
      for (let k = -2; k <= 2; k++) {
        const sy = Math.min(height - 1, Math.max(0, y + k))
        const s = (sy * width + x) * 4
        const w = KERNEL[k + 2]
        br += w * pass[s]
        bg += w * pass[s + 1]
        bb += w * pass[s + 2]
        ba += w * pass[s + 3]
      }
      if (ba <= 1e-6) continue
      // Un-premultiply: the blur of the visible pixels only.
      const blurred = [br / ba, bg / ba, bb / ba]
      for (let c = 0; c < 3; c++) {
        const diff = data[i + c] - blurred[c]
        if (Math.abs(diff) > threshold) data[i + c] = data[i + c] + amount * diff
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Sizes for the AI step
// ---------------------------------------------------------------------------

/** The plain backdrop a piece is put on for the AI clean-up — see makeAiInput in the worker. */
export type Backdrop = "WHITE" | "GREY"

/** Cloudflare's FLUX.2 [klein] takes reference images smaller than 512x512. */
export const AI_INPUT_MAX_SIDE = 504

/**
 * The size the AI step is asked to draw: the input's shape, 1024px on the
 * long side, each side a multiple of 16 inside the model's 256–1920 range.
 * 1024 keeps an edit inside four 512px output tiles — the unit Cloudflare
 * prices by — which is what makes roughly 90 a day fit the free allowance.
 */
export function aiOutputSize(width: number, height: number): { width: number; height: number } {
  const round16 = (value: number) => Math.min(1920, Math.max(256, Math.round(value / 16) * 16))
  if (width >= height) return { width: 1024, height: round16((1024 * height) / width) }
  return { width: round16((1024 * width) / height), height: 1024 }
}

/** Scales (width, height) down so the long side is at most `maxSide`; never enlarges. */
export function fitWithin(
  width: number,
  height: number,
  maxSide: number
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}
