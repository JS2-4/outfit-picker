"use node"

import { action } from "./_generated/server"
import { v } from "convex/values"
import { api, internal } from "./_generated/api"

// Rating an outfit is a matter of taste across several photos at once, which
// is where a bigger model earns its keep, and outfits are rated far less often
// than pieces are analyzed. So this uses Sonnet, not the Haiku that reads a
// single piece (convex/analyze.ts): $2 / $10 per million tokens in and out
// against Haiku 4.5's $1 / $5, so a few cents an outfit.
const MODEL = "claude-sonnet-5-5"

// Tries at a reply that checks out (see readReply) before giving up.
const MAX_ATTEMPTS = 3

// The three things an outfit is rated on. The overall rating is their average.
const SCORE_KEYS = ["cohesion", "silhouette", "style"] as const
type ScoreKey = (typeof SCORE_KEYS)[number]

// The aesthetic it's filed under. The outfits page filters by these.
const KINDS = [
  "minimal",
  "streetwear",
  "workwear",
  "utilitarian",
  "technical",
  "casual",
  "tailored",
  "rugged",
  "avant-garde",
  "sporty",
  "vintage",
  "contemporary",
]

// What the model is told to judge by: the three scores, with the scale they
// share, and what goes into each. COHESION, SILHOUETTE and STYLE are defined
// in the words they're shown with in the app.
const OUTFIT_RATING_GUIDE = `OUTFIT RATING
You are a fashion stylist rating one outfit, made of the pieces in the photos above. Judge it as one visual composition, the way the pieces would look worn together, not whether each piece is good on its own. Be objective and honest: don't go easy on an outfit because someone put it together, and avoid empty praise.

Rate it on exactly three things, each a whole number from 1 to 10:

COHESION: how well the colors, textures, patterns, and individual pieces complement each other.
SILHOUETTE: how well the proportions, fit, layering, and overall shape work together.
STYLE: how intentional, distinctive, and aesthetically appealing the outfit is.

The overall rating is the average of the three, so score each one on its own terms. An outfit with a strong shape in clashing colors has a high SILHOUETTE and a low COHESION, not two middling scores.

==================================================
THE SCALE, FOR EACH OF THE THREE
==================================================
10 = Exceptional. Very difficult to improve.
9 = Excellent. Only minor improvements possible.
8 = Very good. Clearly works and looks intentional, with identifiable weaknesses.
7 = Good. Works competently, but feels somewhat ordinary or underdeveloped.
6 = Decent. Wearable, but several things could be better.
5 = Average. Nothing is seriously wrong, but nothing lifts it either.
4 = Weak. Several noticeable problems.
3 = Poor. It doesn't come together.
2 = Very poor. Major conflicts.
1 = Fundamentally unsuccessful.
Do not inflate scores. Being wearable doesn't make an outfit an 8; 8 or above means it is genuinely strong in that respect.

==================================================
COHESION
==================================================
Colors and how they relate:
- Hue, value (light vs dark), saturation, and warm vs cool.
- The palette: monochromatic, analogous, complementary, neutral, earth-toned, high or low contrast, or mixed.
- Value contrast matters most. Black with dark gray has low hue contrast but some value contrast; black with white has very high value contrast. High contrast isn't automatically better: ask whether it supports the look.
- A dominant, a secondary and an accent color, roughly 60/30/10. A guideline, not a rule.
Textures and fabrics:
- Whether the materials complement each other: cotton, nylon, denim, canvas, wool, fleece, leather, technical fabrics; smooth vs textured; matte vs shiny.
- In a neutral outfit, texture carries much of the interest, since there's less color contrast.
Patterns and graphics:
- How many there are, their scale, and whether they compete or support each other.
The pieces as a set:
- Whether they speak the same visual language: formality, hardware, shape language, fabric and color.
- A contrast between aesthetics (tailored with casual, say) can be deliberate and good if it's controlled. Ask whether it looks intentional or accidental.
- Footwear and accessories count here too: do they reinforce the palette and the look, or add clutter? No accessories is sometimes the better choice.

==================================================
SILHOUETTE
==================================================
Each major piece's shape:
- Tops: slim, regular, relaxed or oversized; boxy or elongated; cropped, standard or long; shoulder width; sleeve volume; structured or draped.
- Bottoms: slim, straight, relaxed, wide or baggy; tapered, straight or flared; rise; length; stacking or pooling; how much fabric sits around the thigh and ankle.
- Outerwear: width, length, shoulder structure, volume, and how it sits over the layer beneath.
Then the outfit as a whole. Ask where the visual volume is:
- A narrow top with wide pants is lower-body dominant; a wide top with narrow pants is upper-body dominant; wide with wide is expansive; a cropped wide top over wide pants is a strong fashion-oriented proportion; a long top over wide pants is continuous and can overwhelm.
- A silhouette doesn't need to be conventionally balanced to be good. Deliberate exaggeration can be the point.
Proportions, as relationships rather than measurements:
- Top length against the pants' rise; top width against pant width; outerwear length against the top; sleeve volume against the torso; how much of the shirt shows under the outerwear; where the waist sits; how much leg shows; headwear against the upper body's volume.
- Whether one piece accidentally overwhelms the rest, and whether there's a deliberate visual hierarchy. When a proportion is questionable, say why, not just that it's too big or too small.
Layering and fit:
- Whether the layers sit well together in length and volume, and whether each piece's fit suits the shape the outfit is going for.
Balance:
- Where the eye goes first: the highest-contrast, most voluminous and most detailed areas, and whether they're placed on purpose. Balance isn't symmetry.
Footwear's shape:
- Wide pants need shoes with enough visual weight to hold the hem; with narrow pants, a very bulky shoe can overwhelm the lower leg.

==================================================
STYLE
==================================================
- Intentional: does it look put together on purpose, with a clear idea behind it, or like pieces that happened to be picked?
- Distinctive: does it have a point of view, or is it generic? Ordinary isn't bad, but it isn't distinctive.
- Appealing: is it attractive as a whole?
- The aesthetic it communicates: minimal, streetwear, workwear, utilitarian, technical, casual, tailored, rugged, avant-garde, sporty, vintage or contemporary.
- Different kinds of good aren't the same thing: an outfit can be more balanced but less interesting, or more wearable but less distinctive. Say which when it matters.
- More pieces or more accessories don't make an outfit more stylish.

==================================================
SUGGESTIONS
==================================================
Lead with the change that would improve the outfit most. For each, say what to change, why it helps, which problem it solves, and what it trades away. For example: "Use the lighter top: the pants are very dark, and a lighter top separates the upper and lower body instead of letting them merge. The tradeoff is that the outfit becomes slightly less understated."
Don't suggest changes for their own sake. If the outfit works, say so and suggest leaving it alone rather than adding pieces.
Flag an obvious mismatch with weather or occasion, such as heavy outerwear for warm weather, without letting practicality outweigh how it looks.`

const REPLY_SHAPE = `Respond with ONLY valid JSON, no other text, in exactly this shape:

{
  "cohesion": { "why": "one or two sentences on how the colors, textures, patterns and pieces work together", "score": 7 },
  "silhouette": { "why": "one or two sentences on the proportions, fit, layering and overall shape", "score": 7 },
  "style": { "why": "one or two sentences on how intentional, distinctive and appealing it is", "score": 7 },
  "kind": "${KINDS.join(" | ")}",
  "strengths": ["short phrase", "short phrase"],
  "weaknesses": ["short phrase", "short phrase"],
  "suggestions": ["the change that would help most, and why", "the next one"],
  "whenToWear": "one sentence on the best occasion or setting for it",
  "name": "a short, catchy 2-4 word name for the outfit",
  "description": "one sentence on the overall look"
}

Write each "why" before its "score", and let the score follow from it. Each "score" is a whole number from 1 to 10 on the scale above, judged on its own terms rather than copied from the others. "kind" is exactly one of the listed words. "strengths" and "weaknesses" have 2-3 short items each; "suggestions" has 1-3, most useful first.`

type Reading = {
  scores: Record<ScoreKey, number>
  scoreNotes: Record<ScoreKey, string>
  kind: string
  strengths: string[]
  weaknesses: string[]
  suggestions: string[]
  whenToWear: string
  name: string
  description: string
}

// The reply, checked: what's to be saved, or what's wrong with it, to ask
// again with. Scores are whole numbers 1-10, every score has its reason, and
// the kind is one the outfits page can filter by.
function readReply(candidate: unknown): { reading: Reading } | { problems: string[] } {
  const reply = (candidate ?? {}) as Record<string, unknown>
  const problems: string[] = []
  const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "")
  const list = (value: unknown, most: number) => (Array.isArray(value) ? value.map(text).filter(Boolean).slice(0, most) : [])

  const scores = {} as Record<ScoreKey, number>
  const scoreNotes = {} as Record<ScoreKey, string>
  for (const key of SCORE_KEYS) {
    const part = (reply[key] ?? {}) as { score?: unknown; why?: unknown }
    const score = typeof part.score === "string" ? Number(part.score) : part.score
    if (typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 10) {
      problems.push(`"${key}.score" must be a whole number from 1 to 10`)
    } else {
      scores[key] = score
    }
    scoreNotes[key] = text(part.why)
    if (scoreNotes[key].length < 15) problems.push(`"${key}.why" was missing or too short: say why the score is what it is`)
  }

  const kind = text(reply.kind).toLowerCase()
  if (!KINDS.includes(kind)) problems.push(`"kind" must be exactly one of: ${KINDS.join(", ")}`)

  const strengths = list(reply.strengths, 3)
  const weaknesses = list(reply.weaknesses, 3)
  const suggestions = list(reply.suggestions, 3)
  if (strengths.length === 0) problems.push(`"strengths" was empty`)
  if (weaknesses.length === 0) problems.push(`"weaknesses" was empty`)
  if (suggestions.length === 0) problems.push(`"suggestions" was empty`)

  const whenToWear = text(reply.whenToWear)
  const name = text(reply.name).slice(0, 60)
  const description = text(reply.description)
  for (const [field, value] of [["whenToWear", whenToWear], ["name", name], ["description", description]]) {
    if (!value) problems.push(`"${field}" was empty`)
  }

  if (problems.length > 0) return { problems }
  return { reading: { scores, scoreNotes, kind, strengths, weaknesses, suggestions, whenToWear, name, description } }
}

// The overall rating: the three scores' average, to one decimal place.
function overallOf(scores: Record<ScoreKey, number>): number {
  return Math.round(((scores.cohesion + scores.silhouette + scores.style) / 3) * 10) / 10
}

export const analyzeOutfit = action({
  args: { device: v.string(), id: v.id("outfits") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    // getOutfit only finds the outfit, and its pieces, for its own device.
    const outfit = await ctx.runQuery(api.outfits.getOutfit, { device: args.device, id: args.id })
    if (!outfit) {
      throw new Error("Outfit not found")
    }
    if (outfit.pieces.length === 0) {
      throw new Error("This outfit has no pieces to analyze")
    }

    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) {
      throw new Error(
        "ANTHROPIC_API_KEY is not set. Run: npx convex env set ANTHROPIC_API_KEY sk-ant-..."
      )
    }

    // Two outerwear pieces are worn one over the other, so say which is which.
    const layered =
      outfit.pieces.some((piece) => piece.slot === "OUTERWEAR 1") &&
      outfit.pieces.some((piece) => piece.slot === "OUTERWEAR 2")
    const pieceName = (piece: (typeof outfit.pieces)[number]) =>
      layered && piece.slot === "OUTERWEAR 1"
        ? "outerwear worn under the other outerwear piece"
        : layered && piece.slot === "OUTERWEAR 2"
          ? "outerwear worn over the other outerwear piece"
          : piece.category.toLowerCase()

    const photos: unknown[] = []
    for (const piece of outfit.pieces) {
      if (!piece.frontImageUrl) continue
      const imageResponse = await fetch(piece.frontImageUrl)
      const contentType = imageResponse.headers.get("content-type") || "image/png"
      const buffer = await imageResponse.arrayBuffer()
      photos.push({
        type: "image",
        source: { type: "base64", media_type: contentType, data: Buffer.from(buffer).toString("base64") },
      })
      photos.push({ type: "text", text: `The image above is the ${pieceName(piece)}.` })
    }

    let reading: Reading | null = null
    let correction = ""
    let lastProblems = ""
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !reading; attempt++) {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 1500,
          messages: [
            {
              role: "user",
              content: [...photos, { type: "text", text: `${correction}${OUTFIT_RATING_GUIDE}\n\n${REPLY_SHAPE}` }],
            },
          ],
        }),
      })
      if (!response.ok) {
        throw new Error(`Claude API error: ${await response.text()}`)
      }
      const data = await response.json()
      const blocks: { type?: unknown; text?: unknown }[] = Array.isArray(data?.content) ? data.content : []
      const raw = blocks
        .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
        .join("")
      let candidate: unknown = null
      try {
        candidate = JSON.parse(raw.replace(/```json\n?|```/g, "").trim())
      } catch {
        candidate = null
      }
      const result = candidate ? readReply(candidate) : { problems: ["the reply wasn't valid JSON"] }
      if ("reading" in result) {
        reading = result.reading
      } else {
        lastProblems = result.problems.join("; ")
        correction = `IMPORTANT CORRECTION: your previous answer had a problem: ${lastProblems}. Fix it this time.\n\n`
      }
    }
    if (!reading) {
      throw new Error(`Couldn't rate this outfit after ${MAX_ATTEMPTS} tries (${lastProblems}). Try again.`)
    }

    await ctx.runMutation(internal.outfits.saveOutfitAnalysis, {
      id: args.id,
      ...reading,
      rating: overallOf(reading.scores),
    })
    return null
  },
})
