"use client"

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ConvexError } from "convex/values"
import type { FunctionReturnType } from "convex/server"
import { useDeviceMutation, useDeviceQuery } from "@/contexts/device"
import { api } from "@/convex/_generated/api"
import { Id } from "@/convex/_generated/dataModel"
import { OutfitModel, type ModelPart } from "@/components/OutfitModel"
import { OutfitSlider, type SliderEntry } from "@/components/OutfitSlider"

// BUILD OUTFIT. Every part of an outfit has its own slider, so there's no
// category to pick first: pick a piece in any row and that row lights up,
// along with the same part of the model drawing beside it.
//
// On a wide screen the rows are stacked on the left (they scroll) and the
// model stands on the right. On a phone the model is on top and one row at a
// time sits in a sheet below it, with tabs to switch rows.
//
// Opened as /outfits/new?with=<piece>, it starts with that piece picked and
// its row lit (BUILD OUTFIT WITH THIS PIECE on a piece's page).

type Item = FunctionReturnType<typeof api.items.getAllItems>[number]
type Slot = ModelPart

type Row = {
  key: Slot
  // Under the model while this row is lit.
  caption: string
  // On the phone's tabs.
  tab: string
  // In "No hat" and "Previous hat".
  noun: string
  // What goes in this row.
  holds: (item: Item) => boolean
  // In the frame when the closet has nothing for this row.
  emptyNote: string
}

// Outerwear is split in two layers: hoodies go under, everything else over.
// HAT, CHAIN and BAG are the accessories with a place on the drawing.
const ROWS: Row[] = [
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

// What an outfit can't be saved without, and how the reminder names each.
const NEEDED: { slot: Slot; words: string }[] = [
  { slot: "shirt", words: "A SHIRT" },
  { slot: "pants", words: "PANTS" },
  { slot: "shoes", words: "FOOTWEAR" },
]

// The window's size, for scaling the wide-screen layout to it. The server
// has no window; it renders as a 1440x900 one, and the browser corrects that
// as it takes over.
function subscribeToResize(onChange: () => void): () => void {
  window.addEventListener("resize", onChange)
  return () => window.removeEventListener("resize", onChange)
}
const windowWidth = () => window.innerWidth
const windowHeight = () => window.innerHeight
// The page's query string, read the same way: the server renders without it.
const noSubscription = () => () => {}
const windowSearch = () => window.location.search

// The wide-screen layout is drawn for a 1440x900 window (rows 780 wide,
// sliders 120, the model 710 tall, and so on) and scaled as a whole to fit the
// window it's in, so it keeps the same spacing on any screen. When the
// window is a wider shape than that, the extra goes to even margins either
// side. The header above it stays 77px.
const DESIGN_WIDTH = 1440
const DESIGN_HEIGHT = 900
const HEADER_HEIGHT = 77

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
  const createOutfit = useDeviceMutation(api.outfits.createOutfit)

  // Picks made here. A row missing from it hasn't been touched, and starts
  // on nothing, or on the piece this page was opened with.
  const [picks, setPicks] = useState<Partial<Record<Slot, Id<"items"> | null>>>({})
  // The row being picked, lit on the model. null shows the whole outfit
  // (click the big piece of the lit row to get there); undefined until
  // anything's clicked, for the row of the piece it was opened with, or SHIRT.
  const [chosenLit, setLit] = useState<Slot | null | undefined>(undefined)
  const [isSaving, setIsSaving] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const width = useSyncExternalStore(subscribeToResize, windowWidth, () => DESIGN_WIDTH)
  const height = useSyncExternalStore(subscribeToResize, windowHeight, () => DESIGN_HEIGHT)
  const scale = Math.min(width / DESIGN_WIDTH, (height - HEADER_HEIGHT) / (DESIGN_HEIGHT - HEADER_HEIGHT))
  // A length from the 1440x900 layout, at this window's scale.
  const px = (length: number) => Math.round(length * scale)

  const itemsById = new Map((items ?? []).map((item) => [item._id, item]))

  // The piece this page was opened with, and the row it goes in.
  const search = useSyncExternalStore(noSubscription, windowSearch, () => "")
  const withId = new URLSearchParams(search).get("with")
  const withItem = withId ? itemsById.get(withId as Id<"items">) : undefined
  const withRow = withItem ? ROWS.find((row) => row.holds(withItem))?.key : undefined
  const lit = chosenLit !== undefined ? chosenLit : (withRow ?? "shirt")

  // A pick whose piece has since been deleted counts as nothing.
  const picked = (slot: Slot): Item | null => {
    const id = slot in picks ? picks[slot] : slot === withRow ? withItem?._id : null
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

  // Bring the lit row into view: its row in the rows column on a wide screen,
  // its tab in the tab strip on a phone. Only that column or strip scrolls:
  // scrollIntoView would scroll the page too, and while the phone's sheet is
  // still rising into place (builder-sheet-in) that dragged the whole page up.
  // Whichever isn't on screen is display:none, and is skipped.
  useEffect(() => {
    if (!lit) return
    for (const el of document.querySelectorAll<HTMLElement>(`[data-row="${lit}"], [data-tab="${lit}"]`)) {
      const box = el.parentElement
      if (!box || el.offsetParent === null) continue
      const outer = box.getBoundingClientRect()
      const inner = el.getBoundingClientRect()
      if (el.dataset.tab) {
        const by = inner.left < outer.left ? inner.left - outer.left - 12 : inner.right > outer.right ? inner.right - outer.right + 12 : 0
        if (by) box.scrollBy({ left: by, behavior: "smooth" })
      } else {
        const by = inner.top < outer.top ? inner.top - outer.top : inner.bottom > outer.bottom - 48 ? inner.bottom - outer.bottom + 48 : 0
        if (by) box.scrollBy({ top: by, behavior: "smooth" })
      }
    }
  }, [lit])

  const rows = ROWS.map((row) => {
    const choices = (items ?? []).filter(row.holds)
    const piece = picked(row.key)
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
        setPicks((current) => ({ ...current, [row.key]: index === 0 ? null : (choices[index - 1]?._id ?? null) })),
    }
  })

  function choose(key: Slot, pick: (index: number) => void, index: number) {
    pick(index)
    setLit(key)
  }

  // The big piece of a row: lights the row up, or, if it's lit already,
  // shows the whole outfit.
  function toggleLit(key: Slot) {
    setLit(lit === key ? null : key)
  }

  const litRow = rows.find((entry) => entry.row.key === lit) ?? null
  const wornCount = ROWS.filter((row) => picked(row.key)).length
  const caption = litRow
    ? { label: litRow.row.caption, name: litRow.pieceName, swatch: litRow.swatch }
    : { label: "WHOLE OUTFIT", name: wornCount === 1 ? "1 piece" : `${wornCount} pieces`, swatch: null }
  const modelLabel = litRow
    ? `The model, with the ${litRow.row.caption.toLowerCase()} lit up`
    : "The model, with the whole outfit"
  const worn = (part: ModelPart) => picked(part) !== null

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
  const sheet = litRow ?? rows[0]
  const rowLabel = (row: Row) => row.caption.charAt(0) + row.caption.slice(1).toLowerCase()

  // The page's arrival (see builder-draw-in in app/globals.css): the model
  // is drawn in straight away, the rows slide in once the closet is here to
  // fill them, and the caption follows the model.
  const ready = items !== undefined

  const captionBlock = (
    <div
      className="builder-fade-in flex min-h-11 shrink-0 flex-col items-center gap-2 text-center"
      style={{ "--delay": "900ms" } as CSSProperties}
    >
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
    <main
      className="flex h-dvh flex-col overflow-hidden bg-white text-black dark:bg-neutral-950 dark:text-white"
      style={{ "--layout-width": `${px(DESIGN_WIDTH)}px`, "--layout-gutter": `${px(32)}px` } as CSSProperties}
    >
      {/* The title is centred against the screen, not the space left between
          the × and SAVE, which are different widths. On a wide screen the ×
          and SAVE line up with the edges of the layout below. */}
      <header className="shrink-0 border-b border-black/10 dark:border-white/10">
        <div className="relative mx-auto flex w-full items-center justify-between px-2 py-2 lg:max-w-[var(--layout-width)] lg:px-[var(--layout-gutter)] lg:py-4">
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
        </div>
      </header>

      {/* Wide screens: the rows, then the model, laid out as on a 1440x900
          window and scaled to fit this one (see DESIGN_WIDTH). */}
      <div className="hidden min-h-0 flex-1 lg:flex">
        <div
          className="mx-auto flex min-h-0 w-full flex-1"
          style={{ maxWidth: px(DESIGN_WIDTH), padding: `${px(24)}px ${px(32)}px`, gap: px(32) }}
        >
          {/* Scrolls without a scrollbar. The last rows fade out at the
              bottom edge, which is the sign there's more; the padding under
              them lets the last one scroll clear of the fade. */}
          <div
            className="no-scrollbar flex min-h-0 shrink-0 flex-col overflow-y-auto pb-12 [mask-image:linear-gradient(to_bottom,black_calc(100%_-_48px),transparent)]"
            style={{ width: px(780), maxWidth: "62%", gap: px(10), paddingRight: px(6) }}
          >
            {rows.map(({ row, entries, index, pick }, order) => {
              const on = lit === row.key
              return (
                <div
                  key={row.key}
                  data-row={row.key}
                  className={`shrink-0 border transition-colors duration-200 ${
                    on
                      ? "border-black/50 bg-black/[0.03] dark:border-white/55 dark:bg-white/[0.045]"
                      : "border-black/10 dark:border-white/10"
                  } ${ready ? "builder-row-in" : "builder-waiting"}`}
                  style={{ padding: `${px(12)}px ${px(8)}px`, borderRadius: px(18), "--row": order } as CSSProperties}
                >
                  <OutfitSlider
                    entries={entries}
                    index={index}
                    onPick={(next) => choose(row.key, pick, next)}
                    onPickedClick={() => toggleLit(row.key)}
                    size={px(120)}
                    label={rowLabel(row)}
                    lit={on}
                    arrows
                    emptyNote={items === undefined ? undefined : row.emptyNote}
                  />
                </div>
              )
            })}
          </div>

          <aside
            className="flex min-w-0 flex-1 flex-col items-center justify-center border-l border-black/10 dark:border-white/10"
            style={{ paddingLeft: px(32), gap: px(20) }}
          >
            <OutfitModel
              lit={lit}
              worn={worn}
              label={modelLabel}
              className="builder-draw-in shrink-0"
              style={{ height: px(710) }}
            />
            {captionBlock}
          </aside>
        </div>
      </div>

      {/* Phones and narrow windows: the model on top, one row in the sheet. */}
      <div className="flex min-h-0 flex-1 flex-col lg:hidden">
        <div className="flex min-h-0 flex-1 flex-col items-center gap-3 px-4 pb-3 pt-4">
          <div className="relative min-h-0 w-full flex-1">
            <OutfitModel
              lit={lit}
              worn={worn}
              label={modelLabel}
              className="builder-draw-in absolute inset-y-0 left-1/2 h-full -translate-x-1/2"
            />
          </div>
          {captionBlock}
        </div>

        <div className="builder-sheet-in shrink-0 rounded-t-[20px] border-t border-black/10 bg-neutral-50 pb-5 pt-2.5 dark:border-white/10 dark:bg-neutral-900">
          <span aria-hidden className="mx-auto mb-3.5 block h-1 w-10 rounded-full bg-black/15 dark:bg-white/20" />
          {/* Scrolls sideways only, like the closet's category tabs. */}
          <div className="no-scrollbar flex touch-pan-x gap-1.5 overflow-x-auto overflow-y-hidden overscroll-x-contain px-3">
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
            className={`mt-3.5 ${ready ? "builder-fade-in" : "builder-waiting"}`}
            entries={sheet.entries}
            index={sheet.index}
            onPick={(next) => choose(sheet.row.key, sheet.pick, next)}
            size={96}
            label={rowLabel(sheet.row)}
            emptyNote={items === undefined ? undefined : sheet.row.emptyNote}
            tileClassName="border border-black/10 bg-white dark:border-white/15 dark:bg-neutral-800"
          />
        </div>
      </div>
    </main>
  )
}
