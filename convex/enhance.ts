import { action, internalMutation } from "./_generated/server"
import { internal } from "./_generated/api"
import { v } from "convex/values"
import { ownerOf } from "./device"

// The AI half of ENHANCE PHOTOS: turns a cut-out of a piece into a clean
// product photo with Cloudflare Workers AI. The rest of the pipeline — the
// cut-out before it and the one after it — runs in the browser; see
// app/photoPipeline.ts.
//
// FLUX.2 [klein] 4B edits an input image from a text instruction, and it's
// covered by Workers AI's free daily allocation: 10,000 "neurons" a day, of
// which one edit at 1024px takes about 110 (one sub-512px input tile plus four
// 512px output tiles), so roughly 90 photos a day cost nothing. The model's
// steps are fixed at 4; the only levers are the prompt and the size.
//
// Runs on the default Convex runtime — fetch, Blob and atob are all there, so
// it doesn't need "use node".
//
// Setup, once:
//   npx convex env set CLOUDFLARE_ACCOUNT_ID <account id>
//   npx convex env set CLOUDFLARE_API_TOKEN <token with Workers AI permission>
const MODEL = "@cf/black-forest-labs/flux-2-klein-4b"

// The browser fetches the model's picture straight from storage, runs it
// through background removal, and uploads the finished cut-out on its own.
// The raw picture is only needed for that round trip, so it's deleted on a
// timer rather than relying on the browser to come back and do it — a closed
// tab would otherwise leave it in storage forever.
const RAW_OUTPUT_LIFETIME_MS = 10 * 60 * 1000

// The model takes input images smaller than 512x512 (Cloudflare's docs).
const MAX_INPUT_SIDE = 511

// What the piece is called in the prompt, by the closet's own subcategories
// (app/page.tsx), falling back to the category. "Footwear" and the plural
// nouns are deliberate: a photo can show one shoe or two, and the prompt
// mustn't talk the model into adding the other one.
const SUBJECTS: Record<string, string> = {
  "T-SHIRTS": "t-shirt",
  "LONG SLEEVE": "long-sleeve top",
  "BUTTON UP": "button-up shirt",
  "LONG PANTS": "trousers",
  SHORTS: "shorts",
  SNEAKERS: "sneakers",
  BOOTS: "boots",
  SANDALS: "sandals",
  SLIDES: "slides",
  HOODIES: "hoodie",
  JACKETS: "jacket",
  VESTS: "vest",
  COATS: "coat",
  BELTS: "belt",
  SUNGLASSES: "sunglasses",
  HATS: "hat",
  JEWELRY: "jewellery",
  BAGS: "bag",
  FRAGRANCES: "fragrance bottle",
}
const CATEGORY_SUBJECTS: Record<string, string> = {
  SHIRTS: "top",
  PANTS: "trousers",
  SHOES: "footwear",
  OUTERWEAR: "jacket",
  ACCESSORIES: "accessory",
}

export function buildPrompt(
  category: string,
  subcategory: string | undefined,
  backdrop: "WHITE" | "GREY"
): string {
  const subject =
    (subcategory && SUBJECTS[subcategory]) || CATEGORY_SUBJECTS[category] || "item"
  return [
    `Turn this photo into a professional e-commerce product photo of the same ${subject}.`,
    // Fidelity first and at length: the closet reads its colour names and
    // its outfit suggestions off this picture, and the photo is only useful
    // if it's still recognisably YOUR piece.
    `Keep every detail of the ${subject} exactly as in the photo: the same colours, fabric and texture,`,
    "prints, graphics, logos, text, labels, stitching, buttons, zips and proportions,",
    "in the same pose and from the same angle.",
    "Smooth out wrinkles and creases, remove lint, dust and stray threads,",
    "and light it with soft, even studio lighting.",
    // The backdrop the browser put the piece on, chosen for contrast with it
    // so the background removal afterwards can find the edges.
    backdrop === "GREY"
      ? "Keep the plain flat mid-grey background exactly as it is."
      : "Keep the plain pure white background exactly as it is.",
    "Nothing else in frame: no shadow, no hanger, no mannequin, no person, no props.",
    category === "SHOES" ? "Show exactly as many shoes as the photo does." : "",
  ]
    .filter(Boolean)
    .join(" ")
}

// Output size as the model accepts it: multiples of 16 inside 256–1920, and
// held to 1024 on the long side here whatever the caller asks — four 512px
// output tiles is what keeps an edit inside the free allowance's budget.
function outputSide(value: number): number {
  const rounded = Math.round(value / 16) * 16
  return Math.min(1024, Math.max(256, Number.isFinite(rounded) ? rounded : 1024))
}

// Width and height of a PNG or JPEG, read from its header. Lets an oversized
// input fail here with a clear reason instead of as an opaque model error.
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  // PNG: the IHDR chunk is always first, at a fixed offset.
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null
      const marker = bytes[i + 1]
      const length = (bytes[i + 2] << 8) | bytes[i + 3]
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isFrame) {
        return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] }
      }
      i += 2 + length
    }
  }
  return null
}

function imageType(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png"
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg"
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return "image/webp"
  return "application/octet-stream"
}

// multipart/form-data, built by hand. Cloudflare requires multipart for this
// model even with no image, and the image part must be named input_image_0.
// Encoding it here rather than handing fetch a FormData keeps the exact bytes
// on the wire under this file's control, and testable outside Convex.
export function multipartBody(
  fields: Record<string, string>,
  file: { name: string; filename: string; type: string; bytes: Uint8Array }
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = `----wardrober${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  parts.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.type}\r\n\r\n`
    )
  )
  parts.push(file.bytes)
  parts.push(encoder.encode(`\r\n--${boundary}--\r\n`))

  const body = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    body.set(part, offset)
    offset += part.length
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` }
}

type CloudflareReply = {
  success?: boolean
  result?: { image?: unknown }
  errors?: { code?: number; message?: string }[]
}

// Turns Cloudflare's failures into something worth reading in the app. The
// two that matter in practice are a token that's wrong and a day's free
// allowance that's spent — the second isn't an error so much as a wait.
export function describeFailure(status: number, reply: CloudflareReply | null, text: string): string {
  const message = reply?.errors?.find((error) => error.message)?.message ?? ""
  if (status === 401 || status === 403 || /authenticat|unauthori[sz]ed|invalid.*token/i.test(message)) {
    return `Cloudflare didn't accept the API token (HTTP ${status}). Check that CLOUDFLARE_API_TOKEN has Workers AI permission and CLOUDFLARE_ACCOUNT_ID is the account it was made in.`
  }
  if (status === 429 || /neuron|allocation|quota|rate limit/i.test(message)) {
    return "Today's free Cloudflare allowance is used up — it resets at midnight UTC."
  }
  const detail = message || text.slice(0, 200) || "no details"
  return `Cloudflare photo clean-up failed (HTTP ${status}): ${detail}`
}

export function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64.replace(/^data:[^,]*,/, ""))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export const enhancePhoto = action({
  args: {
    device: v.string(),
    // The cut-out on its backdrop, under 512px on both sides, as JPEG or PNG.
    // Convex byte values must stay under 1MB, which a 504px JPEG does easily.
    image: v.bytes(),
    width: v.number(),
    height: v.number(),
    backdrop: v.union(v.literal("WHITE"), v.literal("GREY")),
    category: v.string(),
    subcategory: v.optional(v.string()),
  },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    ownerOf(args.device)
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
    const token = process.env.CLOUDFLARE_API_TOKEN
    if (!accountId || !token) {
      throw new Error(
        "Photo clean-up isn't set up yet. Run: npx convex env set CLOUDFLARE_ACCOUNT_ID <id> and npx convex env set CLOUDFLARE_API_TOKEN <token>"
      )
    }

    const input = new Uint8Array(args.image)
    const size = imageSize(input)
    if (!size) throw new Error("The photo sent for clean-up isn't a PNG or JPEG")
    if (size.width > MAX_INPUT_SIDE || size.height > MAX_INPUT_SIDE) {
      throw new Error(`The photo sent for clean-up is ${size.width}×${size.height}; the model needs it under 512px on both sides`)
    }

    const { body, contentType } = multipartBody(
      {
        prompt: buildPrompt(args.category, args.subcategory, args.backdrop),
        width: String(outputSide(args.width)),
        height: String(outputSide(args.height)),
      },
      { name: "input_image_0", filename: "piece", type: imageType(input), bytes: input }
    )

    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${MODEL}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType },
        body,
      }
    )
    const text = await response.text()
    let reply: CloudflareReply | null = null
    try {
      reply = JSON.parse(text) as CloudflareReply
    } catch {
      reply = null
    }
    if (!response.ok || !reply || reply.success === false) {
      throw new Error(describeFailure(response.status, reply, text))
    }
    const image = reply.result?.image
    if (typeof image !== "string" || image.length === 0) {
      throw new Error("Cloudflare answered without an image")
    }

    const bytes = decodeBase64(image)
    const storageId = await ctx.storage.store(new Blob([bytes], { type: imageType(bytes) }))
    await ctx.scheduler.runAfter(RAW_OUTPUT_LIFETIME_MS, internal.enhance.discardRawOutput, {
      storageId,
    })
    const url = await ctx.storage.getUrl(storageId)
    if (!url) throw new Error("Couldn't read back the cleaned-up photo")
    return { url }
  },
})

export const discardRawOutput = internalMutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const file = await ctx.db.system.get("_storage", args.storageId)
    if (file) await ctx.storage.delete(args.storageId)
    return null
  },
})
