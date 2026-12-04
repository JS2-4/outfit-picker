"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ConvexError } from "convex/values"
import type { FunctionReturnType } from "convex/server"
import { useDeviceMutation, useDeviceQuery } from "@/contexts/device"
import { api } from "@/convex/_generated/api"
import { Id } from "@/convex/_generated/dataModel"
import { OutfitModel, type Body, type ModelPart } from "@/components/OutfitModel"
import { OutfitSlider, type SliderEntry } from "@/components/OutfitSlider"

// BUILD OUTFIT. Every part of an outfit has its own slider, so there's no
// category to pick first: pick a piece in any row and that row lights up,
// along with the same part of the model drawing beside it.
//
// On a wide screen the rows are stacked on the left (they scroll) and the
// model stands on the right. On a phone the model is on top and one row at a
// time sits in a sheet below it, with tabs to switch rows.

type Item = FunctionReturnType<typeof api.items.getAllItems>[number]
type Slot = Exclude<ModelPart, "body">

type Row = {
  key: ModelPart
  // Under the model while this row is lit.
  caption: string
  // On the phone's tabs.
  tab: string
  // In "No hat", "Previous hat" and the save reminder.
  noun: string
  // What goes in this row.
  holds?: (item: Item) => boolean
  // In the frame when the closet has nothing for this row.
  emptyNote?: string
}

// Outerwear is split in two layers: hoodies go under, everything else over.
// HAT, CHAIN and BAG are the accessories with a place on the drawing.
const ROWS: Row[] = [
  { key: "body", caption: "BODY", tab: "BODY", noun: "body" },
  {
    key: "shirt",
    caption: "SHIRT",
    tab: "SHIRT",
    noun: "shirt",
    holds: (item) => item.category === "SHIRTS",
    emptyNote: "NO SHIRTS YET",
  },
  {
    key: "hoodie",
    caption: "OUTERWEAR 1",
    tab: "HOODIE",
    noun: "hoodie",
    holds: (item) => item.category === "OUTERWEAR" && item.subcategory === "HOODIES",
    emptyNote: "NO HOODIES YET",
  },
  {
    key: "jacket",
    caption: "OUTERWEAR 2",
    tab: "JACKET",
    noun: "jacket",
    holds: (item) => item.category === "OUTERWEAR" && item.subcategory !== "HOODIES",
    emptyNote: "NO JACKETS YET",
  },
  {
    key: "pants",
    caption: "PANTS",
    tab: "PANTS",
    noun: "pants",
    holds: (item) => item.category === "PANTS",
    emptyNote: "NO PANTS YET",
  },
  {
    key: "shoes",
    caption: "FOOTWEAR",
    tab: "FOOTWEAR",
    noun: "footwear",
    holds: (item) => item.category === "SHOES",
    emptyNote: "NO FOOTWEAR YET",
  },
  {
    key: "hat",
    caption: "HAT",
    tab: "HAT",
    noun: "hat",
    holds: (item) => item.category === "ACCESSORIES" && item.subcategory === "HATS",
    emptyNote: "NO HATS YET",
  },
  {
    key: "chain",
    caption: "CHAIN",
    tab: "CHAIN",
    noun: "chain",
    holds: (item) => item.category === "ACCESSORIES" && item.subcategory === "JEWELRY",
    emptyNote: "NO JEWELRY YET",
  },
  {
    key: "bag",
    caption: "BAG",
    tab: "BAG",
    noun: "bag",
    holds: (item) => item.category === "ACCESSORIES" && item.subcategory === "BAGS",
    emptyNote: "NO BAGS YET",
  },
]

const NOTHING: Record<Slot, Id<"items"> | null> = {
  shirt: null,
  hoodie: null,
  jacket: null,
  pants: null,
  shoes: null,
  hat: null,
  chain: null,
  bag: null,
}

// What an outfit can't be saved without, and how the reminder names each.
const NEEDED: { slot: Slot; words: string }[] = [
  { slot: "shirt", words: "A SHIRT" },
  { slot: "pants", words: "PANTS" },
  { slot: "shoes", words: "FOOTWEAR" },
]

const BODIES: SliderEntry[] = [
  { key: "MALE", label: "Male", img: "/outfit-model/male.png" },
  { key: "FEMALE", label: "Female", img: "/outfit-model/female.png" },
]

// The body last picked here, kept in this browser. Until one is, it's the
// SEX from SIZING HELP, or male.
const BODY_KEY = "wardroberBody"
const BODY_PICKED = "wardrober:body-picked"
let bodyThisVisit: Body | null = null

function readBody(): Body | null {
  try {
    const saved = localStorage.getItem(BODY_KEY)
    if (saved === "MALE" || saved === "FEMALE") return saved
  } catch {
    // Storage is blocked (some private modes): remembered for this visit.
  }
  return bodyThisVisit
}

function subscribeBody(onChange: () => void): () => void {
  window.addEventListener("storage", onChange)
  window.addEventListener(BODY_PICKED, onChange)
  return () => {
    window.removeEventListener("storage", onChange)
    window.removeEventListener(BODY_PICKED, onChange)
  }
}

function saveBody(body: Body) {
  bodyThisVisit = body
  try {
    localStorage.setItem(BODY_KEY, body)
  } catch {
    // See readBody.
  }
  window.dispatchEvent(new Event(BODY_PICKED))
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data.toUpperCase()
  return fallback
}

// "A SHIRT", "A SHIRT AND PANTS", "A SHIRT, PANTS AND FOOTWEAR"
function listWords(words: string[]): string {
  if (words.length <= 1) return words.join("")
  return `${words.slice(0, -1).join(", ")} AND ${words[words.length - 1]}`
}

export default function NewOutfitPage() {
  const router = useRouter()
  const items = useDeviceQuery(api.items.getAllItems)
  const profile = useDeviceQuery(api.sizing.getBodyProfile)
  const createOutfit = useDeviceMutation(api.outfits.createOutfit)

  const [picks, setPicks] = useState(NOTHING)
  // The row being picked, lit on the model. null shows the whole outfit
  // evenly (click the big piece of the lit row to get there).
  const [lit, setLit] = useState<ModelPart | null>("shirt")
  const [isSaving, setIsSaving] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const savedBody = useSyncExternalStore(subscribeBody, readBody, () => null)
  const body: Body = savedBody ?? (profile?.sex === "FEMALE" ? "FEMALE" : "MALE")

  const itemsById = new Map((items ?? []).map((item) => [item._id, item]))
  // A pick whose piece has since been deleted counts as nothing.
  const picked = (slot: Slot): Item | null => {
    const id = picks[slot]
    return id ? (itemsById.get(id) ?? null) : null
  }

  useEffect(() => () => {
    if (noteTimer.current) clearTimeout(noteTimer.current)
  }, [])

  function showNote(text: string) {
    setNote(text)
    if (noteTimer.current) clearTimeout(noteTimer.current)
    noteTimer.current = setTimeout(() => setNote(null), 3200)
  }

  // Bring the lit row into view: its row on a wide screen, its tab on a phone.
  // Whichever isn't on screen is display:none, and scrolling it does nothing.
  useEffect(() => {
    if (!lit) return
    for (const el of document.querySelectorAll<HTMLElement>(`[data-row="${lit}"], [data-tab="${lit}"]`)) {
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" })
    }
  }, [lit])

  const rows = ROWS.map((row) => {
    if (row.key === "body") {
      return {
        row,
        entries: BODIES,
        index: body === "FEMALE" ? 1 : 0,
        pieceName: body === "FEMALE" ? "Female" : "Male",
        swatch: null as string | null,
        pick: (index: number) => saveBody(index === 1 ? "FEMALE" : "MALE"),
      }
    }
    const slot = row.key as Slot
    const choices = (items ?? []).filter((item) => row.holds!(item))
    const piece = picked(slot)
    const entries: SliderEntry[] = [
      {
        key: "none",
        label: items !== undefined && choices.length === 0 ? `No ${row.noun} in the closet yet` : `No ${row.noun}`,
        empty: true,
      },
      ...choices.map((item) => ({
        key: item._id,
        label: item.name ?? item.code,
        img: item.frontImageUrl,
        flip: item.category === "SHOES" && item.needsFlip === true,
        code: item.code,
      })),
    ]
    return {
      row,
      entries,
      index: piece ? 1 + choices.findIndex((item) => item._id === piece._id) : 0,
      pieceName: piece ? (piece.name ?? piece.code) : "Nothing picked",
      swatch: piece ? (piece.colors?.[0]?.hex ?? piece.primaryColor?.hex ?? null) : null,
      pick: (index: number) =>
        setPicks((current) => ({ ...current, [slot]: index === 0 ? null : (choices[index - 1]?._id ?? null) })),
    }
  })

  function choose(key: ModelPart, pick: (index: number) => void, index: number) {
    pick(index)
    setLit(key)
  }

  // The big piece of a row: lights the row up, or, if it's lit already,
  // shows the whole outfit.
  function toggleLit(key: ModelPart) {
    setLit((current) => (current === key ? null : key))
  }

  const litRow = rows.find((entry) => entry.row.key === lit) ?? null
  const wornCount = (Object.keys(NOTHING) as Slot[]).filter((slot) => picked(slot)).length
  const caption = litRow
    ? { label: litRow.row.caption, name: litRow.pieceName, swatch: litRow.swatch }
    : { label: "WHOLE OUTFIT", name: wornCount === 1 ? "1 piece" : `${wornCount} pieces`, swatch: null }
  const modelLabel = litRow
    ? `The model, with the ${litRow.row.caption.toLowerCase()} lit up`
    : "The model, with the whole outfit"
  const worn = (part: ModelPart) => part === "body" || picked(part as Slot) !== null

  const missing = NEEDED.filter(({ slot }) => !picked(slot))
  const canSave = missing.length === 0

  async function handleSave() {
    if (isSaving) return
    if (!canSave) {
      // Take you to the first thing missing, and say what's needed.
      setLit(missing[0].slot)
      showNote(`PICK ${listWords(missing.map((need) => need.words))} FIRST`)
      return
    }
    setIsSaving(true)
    try {
      await createOutfit({
        shirtId: picked("shirt")?._id,
        pantsId: picked("pants")?._id,
        shoesId: picked("shoes")?._id,
        hoodieId: picked("hoodie")?._id,
        jacketId: picked("jacket")?._id,
        accessoryIds: (["hat", "chain", "bag"] as const)
          .map((slot) => picked(slot)?._id)
          .filter((id): id is Id<"items"> => id !== undefined),
      })
      router.push("/outfits")
    } catch (error) {
      // The server's own refusals are said on screen; anything else is a bug.
      if (!(error instanceof ConvexError)) console.error(error)
      showNote(errorText(error, "SAVE FAILED. TRY AGAIN"))
      setIsSaving(false)
    }
  }

  // The phone shows one row at a time: the lit one, or the shirt.
  const sheet = litRow ?? rows[1]

  const captionBlock = (
    <div className="flex min-h-11 shrink-0 flex-col items-center gap-2 text-center">
      <span className="text-[10px] tracking-[0.3em] text-black/50 lg:text-[11px] lg:tracking-[0.25em] dark:text-white/50">
        {caption.label}
      </span>
      <span className="flex items-center gap-2 text-[15px]">
        {caption.swatch && (
          <span
            aria-hidden
            className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/20 dark:border-white/25"
            style={{ background: caption.swatch }}
          />
        )}
        {caption.name}
      </span>
    </div>
  )

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-white text-black dark:bg-neutral-950 dark:text-white">
      {/* The title is centred against the screen, not the space left between
          the × and SAVE, which are different widths. */}
      <header className="relative flex shrink-0 items-center justify-between border-b border-black/10 px-2 py-2 lg:px-8 lg:py-4 dark:border-white/10">
        <Link
          href="/outfits"
          aria-label="Close"
          className="z-10 flex h-11 w-11 items-center justify-center text-3xl leading-none text-black/70 hover:text-black lg:-ml-3 dark:text-white/70 dark:hover:text-white"
        >
          ×
        </Link>

        <span className="pointer-events-none absolute inset-x-0 text-center text-xs tracking-[0.3em] text-black/60 lg:tracking-[0.2em] dark:text-white/60">
          BUILD OUTFIT
        </span>

        {/* Not disabled when something's missing: it's dimmed, and pressing
            it says what's missing and takes you there. */}
        <button
          type="button"
          onClick={handleSave}
          aria-disabled={!canSave || isSaving}
          title={canSave ? undefined : "Pick a shirt, pants and footwear first"}
          className={`z-10 flex h-11 items-center gap-2 px-3 text-[13px] font-bold tracking-[0.1em] transition-opacity duration-150 lg:h-auto lg:rounded-full lg:border lg:border-black/20 lg:px-5 lg:py-2 lg:text-xs lg:font-normal lg:tracking-[0.15em] lg:hover:border-black/40 dark:lg:border-white/20 dark:lg:hover:border-white/40 ${
            canSave && !isSaving ? "" : "opacity-30"
          }`}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            className="hidden h-4 w-4 lg:block"
            aria-hidden
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 12l5 5L20 7" />
          </svg>
          <span className="lg:hidden">{isSaving ? "SAVING" : "SAVE"}</span>
          <span className="hidden lg:inline">{isSaving ? "SAVING" : "SAVE OUTFIT"}</span>
        </button>

        <p
          role="status"
          className={`pointer-events-none absolute left-1/2 top-full z-30 mt-3 -translate-x-1/2 whitespace-nowrap rounded-full bg-black px-4 py-2 text-[10px] tracking-widest text-white transition-opacity duration-200 dark:bg-white dark:text-black ${
            note ? "opacity-100" : "opacity-0"
          }`}
        >
          {note}
        </p>
      </header>

      {/* Wide screens: the rows, then the model. */}
      <div className="hidden min-h-0 flex-1 gap-8 px-8 py-6 lg:flex">
        <div className="flex min-h-0 w-full max-w-[780px] flex-col gap-2.5 overflow-y-auto pr-1.5 [scrollbar-width:thin]">
          {rows.map(({ row, entries, index, pick }) => {
            const on = lit === row.key
            return (
              <div
                key={row.key}
                data-row={row.key}
                className={`shrink-0 rounded-[18px] border px-2 py-3 transition-colors duration-200 ${
                  on
                    ? "border-black/50 bg-black/[0.03] dark:border-white/55 dark:bg-white/[0.045]"
                    : "border-black/10 dark:border-white/10"
                }`}
              >
                <OutfitSlider
                  entries={entries}
                  index={index}
                  onPick={(next) => choose(row.key, pick, next)}
                  onPickedClick={() => toggleLit(row.key)}
                  size={120}
                  label={row.caption.charAt(0) + row.caption.slice(1).toLowerCase()}
                  lit={on}
                  arrows
                  emptyNote={items === undefined ? undefined : row.emptyNote}
                />
              </div>
            )
          })}
        </div>

        <aside className="flex min-w-0 flex-1 flex-col items-center justify-center gap-5 border-l border-black/10 pl-8 dark:border-white/10">
          <OutfitModel
            body={body}
            lit={lit}
            worn={worn}
            label={modelLabel}
            className="h-[min(724px,calc(100dvh-190px))] shrink-0"
          />
          {captionBlock}
        </aside>
      </div>

      {/* Phones and narrow windows: the model on top, one row in the sheet. */}
      <div className="flex min-h-0 flex-1 flex-col lg:hidden">
        <div className="flex min-h-0 flex-1 flex-col items-center gap-3 px-4 pb-3 pt-4">
          <div className="relative min-h-0 w-full flex-1">
            <OutfitModel
              body={body}
              lit={lit}
              worn={worn}
              label={modelLabel}
              className="absolute inset-y-0 left-1/2 h-full -translate-x-1/2"
            />
          </div>
          {captionBlock}
        </div>

        <div className="shrink-0 rounded-t-[20px] border-t border-black/10 bg-neutral-50 pb-5 pt-2.5 dark:border-white/10 dark:bg-neutral-900">
          <span aria-hidden className="mx-auto mb-3.5 block h-1 w-10 rounded-full bg-black/15 dark:bg-white/20" />
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto px-3">
            {rows.map(({ row }) => {
              const on = sheet.row.key === row.key
              return (
                <button
                  key={row.key}
                  type="button"
                  data-tab={row.key}
                  aria-pressed={on}
                  onClick={() => setLit(row.key)}
                  className={`h-10 min-w-[66px] shrink-0 rounded-lg border px-3 text-[10px] tracking-[0.08em] transition-colors duration-200 ${
                    on
                      ? "border-black/45 bg-black/[0.07] text-black dark:border-white/55 dark:bg-white/[0.15] dark:text-white"
                      : "border-black/15 text-black/55 dark:border-white/20 dark:text-white/55"
                  }`}
                >
                  {row.tab}
                </button>
              )
            })}
          </div>
          <OutfitSlider
            key={sheet.row.key}
            className="mt-3.5"
            entries={sheet.entries}
            index={sheet.index}
            onPick={(next) => choose(sheet.row.key, sheet.pick, next)}
            size={96}
            label={sheet.row.caption.charAt(0) + sheet.row.caption.slice(1).toLowerCase()}
            emptyNote={items === undefined ? undefined : sheet.row.emptyNote}
            tileClassName="border border-black/10 bg-white dark:border-white/15 dark:bg-neutral-800"
          />
        </div>
      </div>
    </main>
  )
}
