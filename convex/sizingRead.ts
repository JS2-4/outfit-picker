"use node"

// Reading a size-chart image, separated from the rest of the sizing feature in
// convex/sizing.ts for one hard reason: the directive above puts this file on
// Convex's Node runtime, which is where `Buffer` exists, and Convex only
// accepts that directive in a file that exports nothing but actions. The
// queries and mutations stay next door. convex/analyze.ts and
// convex/analyzeOutfit.ts are split the same way, for the same reason.
//
// This cost a silent failure once already: with this action living in
// sizing.ts, it ran on the default runtime, `Buffer` was undefined, and the
// ReferenceError surfaced as a chart that simply never finished reading. Hence
// the catch-all at the bottom of the handler, which writes any thrown error to
// the chart row so the card can show it instead of swallowing it.

import { action } from "./_generated/server"
import { ConvexError, v } from "convex/values"
import type { GenericActionCtx } from "convex/server"
import { internal } from "./_generated/api"
import { requireAi } from "./ai"
import type { DataModel, Id } from "./_generated/dataModel"
import {
  CANONICAL_MEASUREMENTS,
  DRIVER,
  inToCm,
  isChartPlausible,
  normalizeChartColumn,
  roundCm,
  type GarmentType,
  type MeasurementName,
} from "./fitMath"

// Transcribing a dense numeric table off a photo or a screenshot, and then
// working out whether its chest column describes a body or a garment, is not
// the kind of job to hand a small model. One wrong digit is a wrong size, and
// a wrong BODY/GARMENT call is wrong by two or three sizes — both failures
// look completely plausible in the UI, which is the worst property a failure
// can have. Unlike the closet's colour and material reading (Haiku, in
// convex/analyze.ts), this runs rarely: once per chart, ever.
const CHART_MODEL = "claude-sonnet-5"
const MAX_ATTEMPTS = 3

// Generous because CHART_MODEL runs adaptive thinking and THINKING TOKENS
// COUNT AGAINST THIS BUDGET — the same trap documented at length in
// convex/analyze.ts. A ten-row chart with six columns is only about a
// thousand tokens of JSON; the rest of this is headroom for the reasoning,
// without which the model can spend the whole allowance thinking and return
// no text at all.
const CHART_MAX_TOKENS = 8000


// ---------------------------------------------------------------------------
// Reading the chart image
// ---------------------------------------------------------------------------

// Claude's image block takes a specific set of media types, and the type a
// browser reports is not reliable — a screenshot pasted from the clipboard
// often arrives as application/octet-stream, and sending that back is a 400.
// The bytes themselves are not ambiguous, so they decide.
function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null
  const b = bytes
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png"
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg"
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif"
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return "image/webp"
  }
  return null
}

const CHART_PROMPT = `You are reading a clothing size chart out of an image so an application can compare it against someone's measurements. Return ONLY a JSON object, no prose and no markdown fences.

{
  "chartUnit": "CM" or "IN",
  "sizeRun": "MENS" or "WOMENS" or "UNISEX",
  "basisEvidence": "...",
  "measurementBasis": "BODY" or "GARMENT",
  "notes": "..." or null,
  "sizes": [
    { "label": "M", "measurements": [ { "name": "CHEST", "printedAs": "1/2 chest", "value": 54 } ] }
  ]
}

Field by field:

"chartUnit" — the unit the numbers on the chart are printed in. If the chart gives both, pick whichever column you are reading values from and be consistent. Centimetre charts for adult clothing generally run 80-130 for a chest; inch charts run 32-52. If the printed unit is ambiguous, let the magnitude of the numbers decide and say so in "notes".

"sizeRun" — which size run this chart publishes. Say UNISEX only if the chart itself does.

"basisEvidence" — BEFORE deciding the next field, quote or closely paraphrase the ACTUAL words on the chart that tell you what its numbers describe. Phrases like "to fit chest", "body measurements", "choose your size" point at the body. Phrases like "garment measurements", "measured flat", "laid flat", "product dimensions", "pit to pit", "1/2 chest", "body width" point at the garment itself. If there is genuinely no such wording anywhere on the image, write "no wording — judged by magnitude" and explain in "notes". Do not invent wording that is not there.

"measurementBasis" — follow the evidence you just wrote.
  - "BODY" means the chart lists the body each size is intended to fit ("to fit chest 97-102cm").
  - "GARMENT" means the chart lists the dimensions of the garment itself ("chest, laid flat: 56cm").
This single field is the most consequential thing in your answer: the same number means a medium under one reading and an extra-large under the other. If the wording does not settle it, a chest figure close to the wearer's own chest is a BODY chart, and a chest figure noticeably larger than any real chest — or a half-width like "pit to pit" — is a GARMENT chart.

"sizes" — one entry per size row in the chart, in the order the chart prints them.
  "label" — the size as printed: "S", "M", "32", "32x30", "10". Keep it short and exactly as written.
  "measurements" — only columns that map to one of these names: CHEST, WAIST, HIP, INSEAM, SHOULDER, SLEEVE, LENGTH. Map the chart's own wording onto them (bust and body width are CHEST; seat is HIP; inside leg is INSEAM; back length, body length and HPS-to-hem are LENGTH). SKIP any column that fits none of these rather than forcing it.
    "name" — one of those seven names.
    "printedAs" — the column's heading exactly as it appears on the chart.
    "value" — the number, in "chartUnit", as a FULL circumference for CHEST, WAIST and HIP, and a full length otherwise. Charts often print half-measures: "1/2 chest", "pit to pit", "armpit to armpit" and "body width" are HALF of a circumference, so DOUBLE them here and put the original heading in "printedAs". If a cell gives a range ("97-102"), use the midpoint. Numbers only — no units, no quotes.

"notes" — one short sentence about anything that affects how the chart should be read: a unit you had to infer, a column you skipped, lengths that apply to one fit only, a row you could not read clearly. Null if there is nothing worth saying.

Read every row. If part of the image is cut off or illegible, include the rows you can read and say so in "notes" rather than guessing at the rest.`

// The shape the prompt above asks for. This is a description of what is
// expected, NOT a promise about what arrives — everything below re-checks each
// field at runtime before using it, because this object is parsed from a
// model's output and nothing about its contents is guaranteed.
type ChartReadCandidate = {
  chartUnit?: string
  sizeRun?: string
  basisEvidence?: string
  measurementBasis?: string
  notes?: string
  sizes?: {
    label?: string
    measurements?: { name?: string; value?: number | string; printedAs?: string }[]
  }[]
}

// Claude rejects an image whose base64 payload exceeds about 5MB, which a
// Retina screenshot of a long size table reaches more easily than you would
// think. Checked here so the failure is a sentence the person can act on
// rather than a raw 400 from the API.
const MAX_IMAGE_BYTES = 3_600_000

export const readChart = action({
  args: { device: v.string(), id: v.id("sizeCharts") },
  handler: async (ctx, args): Promise<{ ok: boolean; error?: string }> => {
    // Only the chart's own device can have it read, and only with AI on.
    // Checked before the try below, so a refusal is never written onto the
    // chart as a read error.
    const chart = await ctx.runQuery(internal.sizing.loadChart, { id: args.id })
    if (!chart || chart.owner !== args.device) throw new ConvexError("Chart not found")
    await requireAi(ctx, args.device)
    try {
      return await readChartInner(ctx, args.id)
    } catch (error) {
      // Anything thrown — a missing key, a rejected image, a runtime API that
      // isn't there — gets written to the row so the card can show it. An
      // action that throws tells the user nothing at all: the card just sits
      // there looking unread, which is exactly how the Buffer problem
      // described at the top of this file stayed invisible.
      const message = error instanceof Error ? error.message : String(error)
      await ctx.runMutation(internal.sizing.saveChartRead, {
        id: args.id,
        readError: `Couldn't read this chart: ${message}`,
      })
      return { ok: false, error: message }
    }
  },
})

async function readChartInner(
  ctx: GenericActionCtx<DataModel>,
  id: Id<"sizeCharts">
): Promise<{ ok: boolean; error?: string }> {
  const chart = await ctx.runQuery(internal.sizing.loadChart, { id })
  if (!chart) throw new Error("Chart not found")

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Run `npx convex env set ANTHROPIC_API_KEY sk-ant-...` in this project."
    )
  }

  const blob = await ctx.storage.get(chart.imageId)
  if (!blob) throw new Error("Chart image is missing from storage")
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `this image is ${(bytes.length / 1_000_000).toFixed(1)}MB and the limit is about 3.6MB — crop it to just the size table, or screenshot it at a smaller zoom`
    )
  }
  const contentType = sniffImageType(bytes) ?? (blob.type || "image/png")
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(contentType)) {
    throw new Error(
      `this file is ${contentType}, which Claude can't read — save the chart as a PNG or JPEG first`
    )
  }
  const base64Image = Buffer.from(bytes).toString("base64")

  // The driving column for THIS chart's garment type. Checked for ordering
  // below, because it is the one column a misread actually changes the
  // answer through.
  const driver: MeasurementName = DRIVER[chart.garmentType as GarmentType] ?? "CHEST"

  let lastAttemptDescription = ""

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const isFinalAttempt = attempt === MAX_ATTEMPTS
    const promptText = lastAttemptDescription
      ? `${CHART_PROMPT}\n\nA previous attempt at this same image failed because ${lastAttemptDescription}. Read the chart again and fix that specifically.`
      : CHART_PROMPT

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: CHART_MODEL,
        max_tokens: CHART_MAX_TOKENS,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: contentType, data: base64Image },
              },
              { type: "text", text: promptText },
            ],
          },
        ],
      }),
    })

    if (!response.ok) {
      throw new Error(`Claude API error: ${await response.text()}`)
    }

    const data = await response.json()

    // Same shape handling as convex/analyze.ts: an adaptive-thinking model
    // puts one or more `thinking` blocks ahead of the text, so content[0]
    // is not the answer. Collecting every text block works for both shapes.
    const blocks: { type?: string; text?: string }[] = Array.isArray(data.content)
      ? data.content
      : []
    const rawText = blocks
      .filter(
        (block): block is { type: "text"; text: string } =>
          block?.type === "text" && typeof block.text === "string"
      )
      .map((block) => block.text)
      .join("")

    if (!rawText.trim()) {
      lastAttemptDescription =
        data.stop_reason === "max_tokens"
          ? "the response ran out of tokens before writing any output — answer more concisely"
          : "the response contained no text content"
      continue
    }

    let candidate: ChartReadCandidate
    try {
      candidate = JSON.parse(rawText.replace(/```json\n?|```/g, "").trim())
    } catch {
      lastAttemptDescription =
        data.stop_reason === "max_tokens"
          ? "the response was cut off by the token limit before the JSON was closed — read fewer columns if you must, but close the JSON"
          : "the response wasn't valid JSON"
      continue
    }

    const issues: string[] = []
    const notes: string[] = []

    const chartUnit = candidate.chartUnit === "IN" ? "IN" : candidate.chartUnit === "CM" ? "CM" : null
    if (!chartUnit) issues.push(`"chartUnit" was ${JSON.stringify(candidate.chartUnit)} rather than "CM" or "IN"`)

    const basis =
      candidate.measurementBasis === "BODY" || candidate.measurementBasis === "GARMENT"
        ? candidate.measurementBasis
        : null
    if (!basis) issues.push(`"measurementBasis" was ${JSON.stringify(candidate.measurementBasis)} rather than "BODY" or "GARMENT"`)

    // The evidence field exists to make the basis call follow the chart's
    // own wording rather than a hunch, so an empty one means the reasoning
    // it was meant to force didn't happen.
    const basisEvidence =
      typeof candidate.basisEvidence === "string" && candidate.basisEvidence.trim()
        ? candidate.basisEvidence.trim().slice(0, 300)
        : null
    if (!basisEvidence) issues.push(`"basisEvidence" was empty — say what on the chart tells you whether its numbers describe a body or a garment`)

    const sizeRun =
      candidate.sizeRun === "MENS" ||
      candidate.sizeRun === "WOMENS" ||
      candidate.sizeRun === "UNISEX"
        ? candidate.sizeRun
        : undefined

    const toCm = (value: number) => roundCm(chartUnit === "IN" ? inToCm(value) : value)

    type Cell = {
      name: string
      value: number
      printedAs?: string
      doubled?: boolean
      // What the chart itself prints, in chartUnit. Set once in the first
      // pass and never touched again, so it survives the conversion to cm,
      // the half-measure doubling and the scale repair below.
      printedValue: number
    }
    const seenLabels = new Set<string>()
    const dropped: string[] = []

    // FIRST PASS: take the rows down exactly as reported, converted to cm but
    // otherwise untouched. Nothing is judged yet, because the checks that
    // matter — is this column a half-measure, is one row on a different scale
    // from its neighbours — can only be answered by looking at a whole column
    // at once. See normalizeChartColumn in convex/fitMath.ts.
    const rawSizes: { label: string; cells: Cell[] }[] = []
    for (const row of Array.isArray(candidate.sizes) ? candidate.sizes : []) {
      const label = typeof row?.label === "string" ? row.label.trim().slice(0, 16) : ""
      if (!label || seenLabels.has(label)) continue
      seenLabels.add(label)

      const seenNames = new Set<string>()
      const cells: Cell[] = []
      for (const cell of Array.isArray(row.measurements) ? row.measurements : []) {
        const name = cell?.name
        if (typeof name !== "string") continue
        if (!(CANONICAL_MEASUREMENTS as readonly string[]).includes(name)) continue
        if (seenNames.has(name)) continue
        const raw = typeof cell.value === "number" ? cell.value : Number(cell?.value)
        if (!Number.isFinite(raw) || raw <= 0) continue
        seenNames.add(name)
        cells.push({
          name,
          value: toCm(raw),
          printedValue: raw,
          printedAs:
            typeof cell.printedAs === "string" && cell.printedAs.trim()
              ? cell.printedAs.trim().slice(0, 60)
              : undefined,
        })
      }
      if (cells.length > 0) rawSizes.push({ label, cells })
    }

    // SECOND PASS: normalise column by column, then put the rows back
    // together. A column's heading is whatever the chart printed, so the first
    // row to carry one speaks for the column.
    let repairedColumns = 0
    for (const name of CANONICAL_MEASUREMENTS) {
      const occurrences = rawSizes
        .map((size) => size.cells.find((cell) => cell.name === name))
        .filter((cell): cell is Cell => cell !== undefined)
      if (occurrences.length === 0) continue

      const heading = occurrences.find((cell) => cell.printedAs)?.printedAs
      const normalized = normalizeChartColumn(
        name as MeasurementName,
        occurrences.map((cell) => cell.value),
        heading
      )
      occurrences.forEach((cell, index) => {
        cell.value = normalized.values[index]
        cell.doubled = normalized.doubled || undefined
      })
      if (normalized.repaired > 0) repairedColumns++
    }

    if (repairedColumns > 0) {
      notes.push(
        "One or more rows were printed at twice the scale of the rest of their column and have been brought back into line — worth checking against the image."
      )
    }

    const sizes: { label: string; measurements: Cell[] }[] = []
    for (const { label, cells } of rawSizes) {
      const measurements = cells.filter((cell) => {
        // Outside any possible range for a GARMENT — wider bounds than a body,
        // since an oversized piece legitimately measures larger than anyone —
        // is a transcription error. A 540cm chest is a decimal point in the
        // wrong place, and worth another attempt.
        if (isChartPlausible(cell.name as MeasurementName, cell.value)) return true
        dropped.push(`${label} ${cell.name}`)
        return false
      })
      if (measurements.length > 0) sizes.push({ label, measurements })
    }

    if (dropped.length > 0) {
      if (isFinalAttempt) {
        notes.push(`Skipped ${dropped.length} value(s) outside any plausible range: ${dropped.slice(0, 4).join(", ")}.`)
      } else {
        issues.push(`these values are impossible for real clothing and are probably misread digits or a misplaced decimal point: ${dropped.slice(0, 6).join(", ")}`)
      }
    }

    if (sizes.length === 0) {
      issues.push("no readable size rows came back at all")
    } else if (sizes.length === 1 && !isFinalAttempt) {
      issues.push("only one size row came back — read every row in the table, not just one")
    }

    // Ordering check. A chart's driving column always runs one way: sizes
    // get bigger, or (rarely) the table is printed largest-first. A column
    // that goes up, down and up again has had a row misaligned, which is
    // the failure mode this catch exists for — the numbers all look
    // individually reasonable, so nothing else would notice.
    const driverValues = sizes
      .map((size) => size.measurements.find((m) => m.name === driver)?.value)
      .filter((value): value is number => typeof value === "number")
    if (driverValues.length >= 3) {
      const ascending = driverValues.every((value, i) => i === 0 || value >= driverValues[i - 1])
      const descending = driverValues.every((value, i) => i === 0 || value <= driverValues[i - 1])
      if (!ascending && !descending) {
        // Reported in the chart's own unit, not the centimetres stored here, so
      // the figures quoted back to the model are ones it can recognise on the
      // image it is looking at.
      const asRead = driverValues
        .map((value) => (chartUnit === "IN" ? (value / 2.54).toFixed(1) : String(value)))
        .join(", ")
      const message = `the ${driver.toLowerCase()} column still isn't in order across the sizes after normalisation (${asRead}${chartUnit === "IN" ? " in" : " cm"}, as full circumferences), which usually means a row was read against the wrong size`
        if (isFinalAttempt) notes.push("The sizes aren't in a consistent order — check them against the image.")
        else issues.push(message)
      }
    }

    if (issues.length > 0) {
      lastAttemptDescription = issues.join("; ")
      if (!isFinalAttempt) continue
      // Out of attempts. Save whatever is usable along with the reason, so
      // the card can show the rows it did get and say what was wrong,
      // rather than showing nothing.
      await ctx.runMutation(internal.sizing.saveChartRead, {
        id,
        chartUnit: chartUnit ?? undefined,
        measurementBasis: basis ?? undefined,
        sizeRun,
        basisEvidence: basisEvidence ?? undefined,
        sizes: sizes.length > 0 ? sizes : undefined,
        readNotes: notes.length > 0 ? notes.join(" ") : undefined,
        readError: `Couldn't fully read this chart after ${MAX_ATTEMPTS} attempts: ${issues.join("; ")}.`,
      })
      return { ok: false, error: issues.join("; ") }
    }

    if (typeof candidate.notes === "string" && candidate.notes.trim()) {
      notes.unshift(candidate.notes.trim().slice(0, 400))
    }

    await ctx.runMutation(internal.sizing.saveChartRead, {
      id,
      chartUnit: chartUnit!,
      measurementBasis: basis!,
      sizeRun,
      basisEvidence: basisEvidence!,
      sizes,
      readNotes: notes.length > 0 ? notes.join(" ") : undefined,
      readError: undefined,
    })
    return { ok: true }
  }

  // Reached only when every attempt failed before producing anything to
  // validate (no text, or unparseable JSON, three times over).
  await ctx.runMutation(internal.sizing.saveChartRead, {
    id,
    readError: `Couldn't read this chart after ${MAX_ATTEMPTS} attempts: ${lastAttemptDescription}.`,
  })
  return { ok: false, error: lastAttemptDescription }
}
