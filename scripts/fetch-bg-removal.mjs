// Puts the background-removal model files in public/bg-removal, where the photo
// worker loads them from (BG_REMOVAL_PUBLIC_PATH in app/photoPipeline.ts). Runs
// before `dev` and `build`; public/bg-removal is gitignored.
//
// The same job as finance-app's scripts/copy-ocr.mjs, with one difference:
// these files can't be copied out of node_modules. imgly stopped publishing
// them to npm at 1.4.5 (@imgly/background-removal-data) and this app runs
// 1.7.0, so they're fetched from imgly's CDN — where the library would load
// them from at runtime anyway — once, at build time, and served by this app
// from then on.
//
// Only what the app uses is fetched: the isnet_fp16 model (the library's
// default, and the worker never asks for another) and the CPU WebAssembly
// runtime. That's 26 files and 100MB of a 344MB set; the full-precision and
// 8-bit models and the WebGPU runtime are never loaded. Every file is checked
// against its SHA-256, which imgly uses as the file's name, so a truncated or
// altered download fails the build instead of shipping.
//
// Downloads are also cached in node_modules/.cache, which build caches such as
// Vercel's normally keep, so as a rule only the first build downloads anything.
// Files already in public/bg-removal (a local checkout that has run this
// before) are left alone.

import { createHash } from "node:crypto"
import { copyFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import path from "node:path"

const OUT = "public/bg-removal"
const CACHE = "node_modules/.cache/bg-removal"
const NEEDED = [
  "/models/isnet_fp16",
  "/onnxruntime-web/ort-wasm-simd-threaded.mjs",
  "/onnxruntime-web/ort-wasm-simd-threaded.wasm",
]
const PARALLEL = 4
const ATTEMPTS = 3

const { version } = JSON.parse(
  await readFile("node_modules/@imgly/background-removal/package.json", "utf8")
)
// BG_REMOVAL_SOURCE points at a mirror instead — any URL laid out like the CDN.
const source =
  process.env.BG_REMOVAL_SOURCE ??
  `https://staticimgly.com/@imgly/background-removal-data/${version}/dist/`

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex")

async function sizeOf(file) {
  try {
    return (await stat(file)).size
  } catch {
    return -1
  }
}

async function download(name) {
  const url = new URL(name, source)
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (attempt >= ATTEMPTS) {
        throw new Error(`Couldn't download ${url} after ${ATTEMPTS} attempts: ${error.message}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
    }
  }
}

// Written under a temporary name and renamed into place, so an interrupted
// run never leaves a half-written file that a later run would trust.
async function writeAtomically(file, data) {
  const partial = `${file}.partial`
  await writeFile(partial, data)
  await rename(partial, file)
}

await mkdir(OUT, { recursive: true })
await mkdir(CACHE, { recursive: true })

// The manifest maps each resource to its chunks. Unlike the chunks it isn't
// named by its hash, so a copy is reused only if it's this version's and lists
// everything needed. The cached copy is filed under its version; the one in
// public/ is tagged with it in .version, so upgrading the library fetches the
// new manifest instead of serving the old one. (An untagged copy in public/
// predates this script and is taken to be current: the app was using it.)
const tagFile = path.join(OUT, ".version")
const tag = (await readFile(tagFile, "utf8").catch(() => null))?.trim()
const candidates = [path.join(CACHE, `resources-${version}.json`)]
if (tag === undefined || tag === version) candidates.push(path.join(OUT, "resources.json"))
let manifestText = null
for (const candidate of candidates) {
  try {
    const text = await readFile(candidate, "utf8")
    const parsed = JSON.parse(text)
    if (NEEDED.every((key) => Array.isArray(parsed[key]?.chunks))) {
      manifestText = text
      break
    }
  } catch {
    // missing or unreadable: try the next place
  }
}
if (!manifestText) manifestText = (await download("resources.json")).toString("utf8")
const manifest = JSON.parse(manifestText)
for (const key of NEEDED) {
  if (!Array.isArray(manifest[key]?.chunks)) {
    throw new Error(`The model manifest from ${source} has no entry for ${key}`)
  }
}
await writeAtomically(path.join(OUT, "resources.json"), manifestText)
await writeAtomically(tagFile, `${version}\n`)
await writeAtomically(path.join(CACHE, `resources-${version}.json`), manifestText)

const chunks = NEEDED.flatMap((key) =>
  manifest[key].chunks.map((chunk) => ({ name: chunk.name, size: chunk.offsets[1] - chunk.offsets[0] }))
)
for (const { name } of chunks) {
  if (!/^[0-9a-f]{64}$/.test(name)) throw new Error(`Unexpected model file name in the manifest: ${name}`)
}

const counts = { present: 0, cached: 0, downloaded: 0 }
const queue = [...chunks]
async function worker() {
  for (let chunk = queue.shift(); chunk; chunk = queue.shift()) {
    const target = path.join(OUT, chunk.name)
    // Already in place at the right size: a local checkout that has run this
    // before. Size rather than hash, to keep `npm run dev` quick to start.
    if ((await sizeOf(target)) === chunk.size) {
      counts.present++
      continue
    }
    const cached = path.join(CACHE, chunk.name)
    if ((await sizeOf(cached)) === chunk.size && sha256(await readFile(cached)) === chunk.name) {
      await copyFile(cached, target)
      counts.cached++
      continue
    }
    const data = await download(chunk.name)
    if (data.length !== chunk.size || sha256(data) !== chunk.name) {
      const problem =
        data.length !== chunk.size
          ? `got ${data.length} bytes, expected ${chunk.size}`
          : "its contents don't match its SHA-256"
      throw new Error(`${chunk.name} from ${source} failed its integrity check (${problem})`)
    }
    await writeAtomically(cached, data)
    await writeAtomically(target, data)
    counts.downloaded++
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker))

const megabytes = (chunks.reduce((total, chunk) => total + chunk.size, 0) / 1e6).toFixed(1)
console.log(
  `Background-removal model ready in ${OUT}: ${chunks.length} files, ${megabytes} MB ` +
    `(${counts.downloaded} downloaded, ${counts.cached} from cache, ${counts.present} already there)`
)
