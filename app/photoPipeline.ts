// The browser side of the photo pipeline, shared by the closet's Add Item form
// (app/page.tsx) and the item page's edit menu (app/item/[id]/page.tsx). Both
// used to carry their own copy of the worker plumbing, kept in sync by hand.
//
// A photo goes through, in order:
//
//   1. app/photoProcessing.worker.ts — background removal, the free colour
//      clean-up (app/photoMath.ts), resize, edge hardening and framing. All on
//      the device; nothing leaves it.
//   2. Optionally, the AI clean-up (convex/enhance.ts): a small copy of the
//      cut-out goes to Cloudflare's FLUX.2 [klein], which redraws it as a
//      product photo, and the result comes back through the worker to be cut
//      out and framed like any other photo.
//
// The plain cut-out from step 1 is always kept. The AI step is allowed to fail
// — not set up, the day's free allowance used up, a picture that won't cut out
// — and when it does, the piece simply keeps its plain cut-out.

import type { Id } from "@/convex/_generated/dataModel"
import type { Backdrop } from "./photoMath"

// Where the background-removal model's files are served from. Self-hosted in
// public/bg-removal so the model loads from this origin rather than a CDN.
export const BG_REMOVAL_PUBLIC_PATH = "/bg-removal/"

type Shape = { coverage: number; aspect: number }
type AiInput = { blob: Blob; backdrop: Backdrop; outWidth: number; outHeight: number }
type WorkerReply = { blob?: Blob; shape?: Shape; aiInput?: AiInput; error?: string }

// Spins up a fresh worker per call (rather than one shared worker) so
// concurrent uploads — e.g. submitting a second Add Item while an earlier one
// is still processing, which the pendingUploads list explicitly supports —
// can never cross-talk with each other's postMessage responses. Worker
// start-up cost is negligible next to the model inference it's about to run.
function runPhotoTask(message: Record<string, unknown>): Promise<WorkerReply> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./photoProcessing.worker.ts", import.meta.url), {
      type: "module",
    })
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      worker.terminate()
      if (event.data?.error) reject(new Error(event.data.error))
      else resolve(event.data)
    }
    worker.onerror = (event: ErrorEvent) => {
      worker.terminate()
      reject(event.error ?? new Error(event.message))
    }
    worker.postMessage(message)
  })
}

// Only ever read inside a function: this module is imported by pages that
// also render on the server, where `window` doesn't exist.
function bgRemovalPath(): string {
  return `${window.location.origin}${BG_REMOVAL_PUBLIC_PATH}`
}

/**
 * A small JPEG copy of a photo, for a quick look by AI before anything is
 * saved: the Add Item form's category check (checkCategory in
 * convex/analyze.ts). On white, in case the photo has transparent parts.
 */
export async function smallJpeg(file: Blob, maxSide = 640): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext("2d")
  if (!context) throw new Error("This browser can't draw the photo")
  context.fillStyle = "#ffffff"
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return await new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Couldn't make a small copy of the photo"))),
      "image/jpeg",
      0.85
    )
  )
}

export type GenerateUploadUrl = () => Promise<string>

export type EnhancePhoto = (args: {
  image: ArrayBuffer
  width: number
  height: number
  backdrop: Backdrop
  category: string
  subcategory?: string
}) => Promise<{ url: string }>

type CleanUpOptions = {
  category: string
  subcategory?: string
  enhancePhoto: EnhancePhoto
  generateUploadUrl: GenerateUploadUrl
}

export async function uploadImage(
  generateUploadUrl: GenerateUploadUrl,
  blob: Blob
): Promise<Id<"_storage">> {
  const uploadUrl = await generateUploadUrl()
  const result = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": blob.type || "image/png" },
    body: blob,
  })
  if (!result.ok) throw new Error(`Upload failed (HTTP ${result.status})`)
  const { storageId } = await result.json()
  return storageId
}

// A cleaned-up picture is only kept if it cut out like the original did: the
// same share of its frame, the same shape, within a margin. Every cut-out is
// framed identically (cropToContent in the worker), so the two should agree.
// The model redraws the piece, so a little drift is expected — sleeves sit a
// touch differently. A lot of drift means the background removal couldn't
// find the piece on the model's backdrop, or the model changed what the piece
// is, and in both cases the original is better than half a shirt.
export function sameShape(original: Shape, cleaned: Shape): boolean {
  const coverage = cleaned.coverage / original.coverage
  const aspect = cleaned.aspect / original.aspect
  return coverage >= 0.65 && coverage <= 1.5 && aspect >= 0.8 && aspect <= 1.25
}

async function cleanUp(
  aiInput: AiInput,
  original: Shape,
  options: CleanUpOptions
): Promise<Id<"_storage">> {
  const { url } = await options.enhancePhoto({
    image: await aiInput.blob.arrayBuffer(),
    width: aiInput.outWidth,
    height: aiInput.outHeight,
    backdrop: aiInput.backdrop,
    category: options.category,
    subcategory: options.subcategory,
  })
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Couldn't download the cleaned-up photo (HTTP ${response.status})`)
  const finished = await runPhotoTask({
    task: "finish",
    file: await response.blob(),
    publicPath: bgRemovalPath(),
  })
  if (!finished.blob || !finished.shape) throw new Error("The cleaned-up photo couldn't be processed")
  if (!sameShape(original, finished.shape)) {
    throw new Error("The cleaned-up photo didn't cut out cleanly, so the original was kept")
  }
  return await uploadImage(options.generateUploadUrl, finished.blob)
}

export type ProcessedPhoto = {
  /** The photo to show — the cleaned-up one when there is one. */
  imageId: Id<"_storage">
  /** Both set only when a cleaned-up version was made. */
  originalImageId?: Id<"_storage">
  enhancedImageId?: Id<"_storage">
  /** Why the clean-up didn't happen, when it was asked for and failed. */
  enhanceError?: string
}

/**
 * Processes and uploads a new photo. With `enhance`, also makes the AI
 * clean-up — and if that fails for any reason, returns the plain cut-out
 * with the reason, rather than failing the upload.
 */
export async function processPhoto(
  file: File,
  options: CleanUpOptions & { enhance: boolean }
): Promise<ProcessedPhoto> {
  const processed = await runPhotoTask({
    task: "process",
    file,
    publicPath: bgRemovalPath(),
    prepareAiInput: options.enhance,
  })
  if (!processed.blob) throw new Error("Photo processing returned nothing")
  const originalImageId = await uploadImage(options.generateUploadUrl, processed.blob)
  if (!options.enhance || !processed.aiInput || !processed.shape) return { imageId: originalImageId }

  try {
    const enhancedImageId = await cleanUp(processed.aiInput, processed.shape, options)
    return { imageId: enhancedImageId, originalImageId, enhancedImageId }
  } catch (err) {
    console.error("Photo clean-up failed; keeping the plain cut-out.", err)
    return {
      imageId: originalImageId,
      enhanceError: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Makes the AI clean-up of a photo that's already saved — its plain cut-out,
 * at `sourceUrl` — and uploads it. Throws with a readable reason on failure;
 * nothing is saved in that case.
 */
export async function enhanceSavedPhoto(
  sourceUrl: string,
  options: CleanUpOptions
): Promise<Id<"_storage">> {
  const response = await fetch(sourceUrl)
  if (!response.ok) throw new Error(`Couldn't load the current photo (HTTP ${response.status})`)
  const prepared = await runPhotoTask({ task: "prepare", file: await response.blob() })
  if (!prepared.aiInput || !prepared.shape) throw new Error("The current photo couldn't be prepared")
  return await cleanUp(prepared.aiInput, prepared.shape, options)
}
