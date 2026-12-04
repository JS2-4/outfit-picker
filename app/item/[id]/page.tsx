"use client"

import {
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  ViewTransition,
  type CSSProperties,
  type ReactNode,
} from "react"
import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import type { FunctionReturnType } from "convex/server"
import { useDeviceAction, useDeviceMutation, useDeviceQuery } from "@/contexts/device"
import { api } from "@/convex/_generated/api"
import { Id } from "@/convex/_generated/dataModel"
import { enhanceSavedPhoto, processPhoto } from "../../photoPipeline"

// Photo processing — background removal, the free colour clean-up, framing,
// and the optional AI clean-up — lives in app/photoPipeline.ts, shared with
// the closet's Add Item form.

type PhotoSide = "front" | "back"

// Under each saved photo in the edit menu: make an AI clean-up of it, or —
// once there is one — switch between it and the original, or redo it. These
// act straight away rather than on SAVE: they work on the photo that's
// already saved, both versions are always kept, and any of them can be
// undone from right here. The segmented control is the same one as the
// sizing page's IN / LB · CM / KG switch.
function PhotoVersionControls({
  version,
  busy,
  error,
  onEnhance,
  onShow,
}: {
  version: "ORIGINAL" | "ENHANCED" | null
  busy: boolean
  error: string | null
  onEnhance: () => void
  onShow: (version: "ORIGINAL" | "ENHANCED") => void
}) {
  return (
    <div className="flex flex-col gap-1.5 text-[10px] tracking-widest">
      {version === null ? (
        <button
          type="button"
          onClick={onEnhance}
          disabled={busy}
          className="self-start text-black/60 underline-offset-4 transition-colors duration-200 hover:text-black hover:underline disabled:no-underline disabled:opacity-50 dark:text-white/60 dark:hover:text-white"
        >
          {busy ? "ENHANCING…" : "ENHANCE PHOTO"}
        </button>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div
            role="group"
            aria-label="Photo version"
            className="flex overflow-hidden rounded-lg border border-black/10 dark:border-white/10"
          >
            {(["ORIGINAL", "ENHANCED"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={version === option}
                disabled={busy}
                onClick={() => {
                  if (version !== option) onShow(option)
                }}
                className={`px-2.5 py-1 transition-colors duration-200 ${
                  version === option
                    ? "bg-black text-white dark:bg-white dark:text-black"
                    : "text-black/50 hover:text-black disabled:opacity-50 dark:text-white/50 dark:hover:text-white"
                }`}
              >
                {option}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onEnhance}
            disabled={busy}
            className="text-black/50 transition-colors duration-200 hover:text-black disabled:opacity-50 dark:text-white/50 dark:hover:text-white"
          >
            {busy ? "ENHANCING…" : "REDO"}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="leading-relaxed tracking-normal text-red-500 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  )
}

// The edit menu's fields and pills, as the closet's Add Item modal has them
// (detailField and its category pills in app/page.tsx).
const editField =
  "w-full min-w-0 rounded-lg border border-black/10 bg-white px-3 py-2 text-sm tracking-normal text-black dark:border-white/10 dark:bg-neutral-900 dark:text-white"
const editPillOn = "border-black bg-black text-white dark:border-neutral-200 dark:bg-neutral-200 dark:text-black"
const editPillOff =
  "border-black/10 text-black/50 hover:text-black dark:border-white/10 dark:text-white/50 dark:hover:text-white"

// An on/off row in the edit menu: Add Item's SwitchRow (app/page.tsx).
function EditSwitch({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <label className="flex items-center justify-between gap-3">
      {label}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 ${
          checked ? "bg-black dark:bg-white" : "bg-black/15 dark:bg-white/15"
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 dark:bg-neutral-900 ${
            checked ? "translate-x-4" : "translate-x-0"
          }`}
        />
      </button>
    </label>
  )
}

// Display-only rename — keep in sync with the same mapping in app/page.tsx.
// SHOES stays the internal/stored value; only the on-screen label changes.
function categoryDisplayName(category?: string | null): string {
  if (category === "SHOES") return "FOOTWEAR"
  return category ?? ""
}

// Fragrances get a different info panel entirely — NOTES / PERFORMANCE /
// WHEN TO APPLY instead of SILHOUETTE / COLOR(S) / MATERIAL, none of which
// describe a scent. Kept in sync with wantsFragranceProfile in
// convex/analyze.ts, which decides whether that data gets generated at all.
function isFragrance(category?: string | null, subcategory?: string | null): boolean {
  return category === "ACCESSORIES" && subcategory === "FRAGRANCES"
}

// The full option list behind each WHEN TO APPLY row. The AI stores only its
// SELECTED options (see whenToApply in convex/schema.ts); these are what the
// row reveals underneath them when expanded, so you can see what wasn't
// picked as well as what was.
//
// MUST stay in sync with FRAGRANCE_WHEN_CATEGORIES in convex/analyze.ts —
// same keys, same option strings. Selections are matched against this list by
// exact string equality (the analyzer stores the canonical spelling for that
// reason), so a drift between the two files shows up as an option that never
// renders as selected.
const WHEN_TO_APPLY_CATEGORIES: {
  key: "timeOfDay" | "season" | "temperature" | "setting" | "outfit"
  label: string
  options: string[]
}[] = [
  {
    key: "timeOfDay",
    label: "TIME OF DAY",
    options: ["Morning", "Afternoon", "Late Afternoon", "Evening", "Night", "All Day"],
  },
  { key: "season", label: "SEASON", options: ["Spring", "Summer", "Fall", "Winter"] },
  { key: "temperature", label: "TEMPERATURE", options: ["Hot", "Warm", "Mild", "Cool", "Cold"] },
  {
    key: "setting",
    label: "SETTING",
    options: [
      "Everyday",
      "School / Work",
      "Casual",
      "Date",
      "Formal",
      "Going Out",
      "Party / Nightlife",
      "Outdoor",
    ],
  },
  {
    key: "outfit",
    label: "OUTFIT",
    options: [
      "Minimal",
      "Streetwear",
      "Smart Casual",
      "Formal",
      "Elevated Casual",
      "Workwear",
      "Rugged",
      "Sporty",
      "Preppy",
      "Relaxed",
      "Luxury",
      "Dark / Edgy",
      "Avant-Garde",
      "Clean / Refined",
    ],
  },
]

// Line-art glyph per WHEN TO APPLY category. Same drawing language as the
// chevrons and header icons already in the app (24-unit viewBox, no fill,
// currentColor stroke) so they sit at the same weight as everything else
// rather than reading as imported iconography.
const WHEN_TO_APPLY_ICONS: Record<string, ReactNode> = {
  timeOfDay: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  season: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 10h18" />
    </>
  ),
  temperature: <path d="M14 14.76V5a2 2 0 10-4 0v9.76a4 4 0 104 0z" />,
  setting: (
    <>
      <path d="M12 21s7-6.2 7-11a7 7 0 10-14 0c0 4.8 7 11 7 11z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  outfit: <path d="M12 7a2.5 2.5 0 112.5 2.5c-1.5 0-2.5.8-2.5 2M12 11.5 3.5 17.2A1.5 1.5 0 004.4 20h15.2a1.5 1.5 0 00.9-2.8L12 11.5z" />,
}

function WhenToApplyIcon({ categoryKey }: { categoryKey: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5 shrink-0"
    >
      {WHEN_TO_APPLY_ICONS[categoryKey]}
    </svg>
  )
}

// One option inside an expanded category. A filled check marks a pick and a
// hollow ring marks one that wasn't chosen — which is more informative than
// just dimming the text, because it shows the option was CONSIDERED and
// passed over rather than simply being absent from a list.
function WhenToApplyOption({ label, selected }: { label: string; selected: boolean }) {
  return (
    <span
      className={`flex items-center gap-2 ${
        selected ? "" : "text-black/30 dark:text-white/30"
      }`}
    >
      <span
        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full ${
          selected
            ? "bg-black dark:bg-white"
            : "border border-black/15 dark:border-white/15"
        }`}
      >
        {selected && (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-2 w-2 text-white dark:text-black"
          >
            <path d="M20 6L9 17l-5-5" />
          </svg>
        )}
      </span>
      <span className="uppercase">{label}</span>
    </span>
  )
}

// One collapsible WHEN TO APPLY row.
//
// Collapsed it shows just the icon, label and the AI's picks — which is the
// whole point: the panel has five of these and printing every option by
// default would bury the recommendation in a wall of text. The picks stay
// visible in BOTH states, so expanding adds context rather than replacing
// what you were already reading.
//
// Expansion is CONTROLLED from the panel rather than held here, so the single
// SHOW MORE / SHOW LESS control at the bottom and the per-row chevrons can
// drive the same state instead of fighting over two competing sources of
// truth. "Expand all" is then literally every row's own expanded flag set at
// once, which is why the two never disagree about what's open.
//
// The open/close animation uses the grid-template-rows 0fr -> 1fr trick
// (same one the subcategory filter row on the closet page uses) rather than
// animating height, because the content's height isn't known ahead of time
// and `height: auto` isn't animatable. The grid row resolves to the content's
// natural height, and 0fr/1fr interpolate, so it slides instead of snapping —
// and because it's a real layout collapse rather than an overlay, only the
// rows below this one move. Nothing above it shifts.
function WhenToApplyRow({
  categoryKey,
  label,
  options,
  selected,
  expanded,
  onToggle,
}: {
  categoryKey: string
  label: string
  options: string[]
  selected: string[]
  expanded: boolean
  onToggle: () => void
}) {
  const selectedSet = new Set(selected)

  return (
    <div className="border-b border-hairline">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-4 py-2 text-left"
      >
        <span className="flex items-center gap-2.5">
          <span className="text-black/30 dark:text-white/30">
            <WhenToApplyIcon categoryKey={categoryKey} />
          </span>
          {/* The picks line is shown ONLY while collapsed. Once the row is
              open, the very same selections are visible below as the ticked
              options, so keeping the summary would state them twice — and the
              checkmarks say it better, since they show what was passed over as
              well as what was chosen. Collapsing restores it, which is what
              makes the collapsed row still worth reading at a glance.

              Driven by `expanded` rather than by the SHOW MORE button, so a
              row opened by its own chevron behaves identically to one opened
              by SHOW MORE — the two controls share one state, so there's only
              ever one rule here. */}
          <span className="flex flex-col gap-0.5">
            <span className="text-black/40 dark:text-white/40">{label}</span>
            {!expanded && (
              <span className="uppercase">
                {selected.length > 0 ? selected.join(" · ") : "Not analyzed yet"}
              </span>
            )}
          </span>
        </span>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`h-2.5 w-2.5 shrink-0 text-black/40 transition-transform duration-200 dark:text-white/40 ${
            expanded ? "rotate-90" : ""
          }`}
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>

      <div
        className={`grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out ${
          expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        <div className="overflow-hidden">
          {/* Options wrap into columns rather than stacking in one tall
              list. OUTFIT alone has 14 of them, so a single column would add
              14 lines to the panel and make "expand all" unreadably long;
              in columns the same content costs about five. */}
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 pb-3 pl-6 sm:grid-cols-3">
            {options.map((option) => (
              <WhenToApplyOption
                key={option}
                label={option}
                selected={selectedSet.has(option)}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

// The whole fragrance analytics panel: NOTES and PERFORMANCE side by side,
// then the WHEN TO APPLY rows.
//
// NOTES and PERFORMANCE share a row because both are short — stacking them
// would spend twice the vertical space to display the same handful of words,
// and this page's whole constraint is adding information without adding
// scrolling. They collapse to stacked on a narrow window, where two columns
// would squeeze the note lists into unreadable slivers.
function FragrancePanel({
  notes,
  projection,
  longevity,
  whenToApply,
  analyzed,
}: {
  notes?: { top: string[]; middle: string[]; base: string[] } | null
  projection?: string | null
  longevity?: string | null
  whenToApply?: Record<string, string[]> | null
  analyzed: boolean
}) {
  // One shared source of truth for what's open (see WhenToApplyRow): a row's
  // own chevron toggles just its key, SHOW MORE fills the set, SHOW LESS
  // empties it. Because both write to the same place, opening every row by
  // hand leaves the footer reading SHOW LESS, which is what it should say.
  const [expandedKeys, setExpandedKeys] = useState<string[]>([])
  const allExpanded = expandedKeys.length === WHEN_TO_APPLY_CATEGORIES.length

  const toggleKey = (key: string) =>
    setExpandedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    )

  const toggleAll = () =>
    setExpandedKeys(allExpanded ? [] : WHEN_TO_APPLY_CATEGORIES.map((c) => c.key))

  const noteTiers = [
    ["TOP", notes?.top],
    ["MIDDLE", notes?.middle],
    ["BASE", notes?.base],
  ] as const

  // Distinguishes "hasn't run yet" from "ran, and honestly didn't know this
  // fragrance's pyramid" — the second is now a real outcome rather than a
  // gap (see resolveFragranceProfile in convex/analyze.ts), and calling it
  // "Not analyzed yet" would misreport it as work still pending. The edit
  // menu is named because that's the actual fix available to the reader.
  const missingNotesLabel = analyzed ? "Not identified — add in EDIT" : "Not analyzed yet"

  return (
    /* gap-8 between the panel's two blocks, one step up from the gap-6 used
       inside them. It drops WHEN TO APPLY and everything below it by 8px —
       enough to separate the fixed facts at the top from the interactive rows
       underneath, without opening a gap that reads as a missing section. */
    <div className="flex flex-col gap-8 text-xs tracking-widest">
      <div className="grid gap-6 md:grid-cols-2 md:gap-8">
        <div className="flex flex-col gap-2">
          <span className="text-black/60 dark:text-white/60">NOTES</span>
          {noteTiers.map(([label, tierNotes]) => (
            <div
              key={label}
              className="flex flex-col gap-0.5 border-b border-hairline py-2"
            >
              <span className="text-black/40 dark:text-white/40">{label}</span>
              <span
                className={`uppercase ${
                  tierNotes && tierNotes.length > 0 ? "" : "text-black/30 dark:text-white/30"
                }`}
              >
                {tierNotes && tierNotes.length > 0 ? tierNotes.join(", ") : missingNotesLabel}
              </span>
            </div>
          ))}
        </div>

        {/* The single vertical hairline separating the two blocks — kept
            because it's what makes them read as two columns rather than one
            run-on grid, and dropped below md where they stack and it would
            sit in the middle of nothing. */}
        <div className="flex flex-col gap-2 md:border-l md:border-hairline md:pl-8">
          <span className="text-black/60 dark:text-white/60">PERFORMANCE</span>
          {/* PROJECTION first, then LONGEVITY. The left slot used to hold
              PROJECTION TIME — how long the scent keeps throwing — which is a
              real figure but a specialist one; longevity is what people
              actually quote about a fragrance.

              Note the swap changed the VALUE as well as the label: relabelling
              the projection-duration number as "longevity" would have printed
              the wrong figure under the right word, which is precisely the
              conflation the analysis works to prevent. Projection time is
              still produced and validated against longevity, it just isn't
              displayed any more (see convex/schema.ts). */}
          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-0.5 border-b border-hairline py-2">
              <span className="text-black/40 dark:text-white/40">PROJECTION</span>
              <span className="uppercase">{projection ?? "Not analyzed yet"}</span>
            </div>
            <div className="flex flex-col gap-0.5 border-b border-hairline py-2">
              <span className="text-black/40 dark:text-white/40">LONGEVITY</span>
              <span className="uppercase">{longevity ?? "Not analyzed yet"}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-black/60 dark:text-white/60">WHEN TO APPLY</span>
        {WHEN_TO_APPLY_CATEGORIES.map((category) => (
          <WhenToApplyRow
            key={category.key}
            categoryKey={category.key}
            label={category.label}
            options={category.options}
            selected={whenToApply?.[category.key] ?? []}
            expanded={expandedKeys.includes(category.key)}
            onToggle={() => toggleKey(category.key)}
          />
        ))}

        <button
          type="button"
          onClick={toggleAll}
          aria-expanded={allExpanded}
          className="flex items-center justify-center gap-2 py-1 text-black/40 transition-colors duration-200 hover:text-black/70 dark:text-white/40 dark:hover:text-white/70"
        >
          {allExpanded ? "SHOW LESS" : "SHOW MORE"}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`h-2.5 w-2.5 shrink-0 transition-transform duration-200 ${
              allExpanded ? "rotate-180" : ""
            }`}
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>
    </div>
  )
}

// Kept in sync with app/page.tsx's Category type/options — duplicated here
// since there's no shared utils module yet. Used by the EDIT menu's
// CATEGORY/TYPE dropdowns.
type Category = "SHIRTS" | "PANTS" | "SHOES" | "OUTERWEAR" | "ACCESSORIES"

const categories: Category[] = ["SHIRTS", "PANTS", "SHOES", "OUTERWEAR", "ACCESSORIES"]

const subcategoryOptions: Record<Category, string[]> = {
  SHIRTS: ["T-SHIRTS", "LONG SLEEVE", "BUTTON UP", "OTHER"],
  PANTS: ["LONG PANTS", "SHORTS", "OTHER"],
  SHOES: ["SNEAKERS", "BOOTS", "SANDALS", "SLIDES", "OTHER"],
  OUTERWEAR: ["HOODIES", "JACKETS", "VESTS", "COATS"],
  ACCESSORIES: ["BELTS", "SUNGLASSES", "HATS", "JEWELRY", "BAGS", "FRAGRANCES", "OTHER"],
}

// Default color palette for the EDIT menu's COLOR(S) picker — easy to edit:
// it's just this array.
const colorOptions: { name: string; hex: string }[] = [
  { name: "BLACK", hex: "#000000" },
  { name: "WHITE", hex: "#FFFFFF" },
  { name: "GRAY", hex: "#808080" },
  { name: "NAVY", hex: "#1F2A44" },
  { name: "BLUE", hex: "#2563EB" },
  { name: "RED", hex: "#DC2626" },
  { name: "MAROON", hex: "#7F1D1D" },
  { name: "PINK", hex: "#EC4899" },
  { name: "ORANGE", hex: "#EA580C" },
  { name: "YELLOW", hex: "#EAB308" },
  { name: "GREEN", hex: "#16A34A" },
  { name: "OLIVE", hex: "#6B7B3A" },
  { name: "PURPLE", hex: "#7C3AED" },
  { name: "BROWN", hex: "#7C4A2D" },
  { name: "TAN", hex: "#D2B48C" },
  { name: "BEIGE", hex: "#E8DCC8" },
  { name: "CREAM", hex: "#F5F0E6" },
]

// Extra colors only offered for specific categories — currently just the
// metallic tones for ACCESSORIES, which don't make sense as general
// clothing colors in the shared list above.
const categoryColorOptions: Partial<Record<Category, { name: string; hex: string }[]>> = {
  ACCESSORIES: [
    { name: "GOLD", hex: "#D4AF37" },
    { name: "SILVER", hex: "#C0C0C0" },
  ],
}

// Mixes a hex color 35% of the way toward black (DARK) or white (LIGHT),
// so the primary color's swatch dot actually looks like "dark gray" or
// "light gray" instead of showing the same flat swatch no matter what
// TONE (PRIMARY) is set to. Returns the color unchanged if shade isn't
// exactly "LIGHT" or "DARK".
function shadeHex(hex: string, shade?: string | null): string {
  if (shade !== "LIGHT" && shade !== "DARK") return hex
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  const mixTarget = shade === "DARK" ? 0 : 255
  const amount = 0.35
  const blend = (channel: number) => Math.round(channel + (mixTarget - channel) * amount)
  const toHex = (channel: number) => channel.toString(16).padStart(2, "0")
  return `#${toHex(blend(r))}${toHex(blend(g))}${toHex(blend(b))}`
}

// Formats a stored `createdAt` timestamp (a Date.now() value set once at
// createItem time — see convex/items.ts) as MM/DD/YYYY for the PIECE
// ANALYTICS panel's DATE ADDED row. Written out explicitly with
// getMonth()/getDate()/getFullYear() rather than toLocaleDateString(), so
// the format stays fixed as MM/DD/YYYY regardless of the browser's locale.
function formatDate(timestamp: number): string {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  const year = date.getFullYear()
  return `${month}/${day}/${year}`
}

// "Dark gray", "Light blue", "Navy": a colour's name in words, with the
// piece's tone in front of its main colour. Black and white don't take one.
function colorWords(name: string, shade?: string | null): string {
  const toneless = name.toUpperCase() === "BLACK" || name.toUpperCase() === "WHITE"
  const tone = toneless ? "" : shade === "DARK" ? "dark " : shade === "LIGHT" ? "light " : ""
  const words = `${tone}${name.toLowerCase()}`
  return words.charAt(0).toUpperCase() + words.slice(1)
}

// "LONG SLEEVE" → "Long Sleeve", "oversized, cropped" → "Oversized, Cropped".
function titleCase(text: string): string {
  return text.toLowerCase().replace(/(^|[\s,/(-])([a-z])/g, (_, lead: string, letter: string) => lead + letter.toUpperCase())
}

// ---- the window, for the wide layout --------------------------------------
// From 1024px wide the page is laid out as the PIECE DETAILS mockup is: the
// photo card on the left, the details beside it. It's drawn for a 1440x829
// window, the mockup's shape. A smaller window gets it shrunk as a whole to
// fit (CSS zoom), so it keeps the mockup's spacing; a bigger one gets it at
// its own size, centred, since blown up to fill a big monitor it was far too
// big. The header above stays 72px. It's never drawn below 0.8 so the type
// stays readable: a narrower window gets narrower columns, and a very short
// one scrolls. The server has no window and renders it as a 1440x900 one.
const DESIGN_WIDTH = 1440
const DESIGN_HEIGHT = 829
const HEADER_HEIGHT = 72
const MIN_SCALE = 0.8
const MAX_SCALE = 1
// The canvas's padding and the gap between its columns, as its classes have
// them (lg:px-[55px] lg:pt-6 lg:pb-16, lg:gap-x-[60px]).
const PAD_X = 55
const PAD_Y = 24 + 64
const GAP = 60

function subscribeToResize(onChange: () => void): () => void {
  window.addEventListener("resize", onChange)
  return () => window.removeEventListener("resize", onChange)
}
const windowWidth = () => window.innerWidth
const windowHeight = () => window.innerHeight

// ---- PIECE DETAILS ---------------------------------------------------------
// The piece's details, styling and analytics, in tabs: over the page on a
// phone, in place of the details column on a wide screen. The open tab is in
// the address (#details, #styling, #analytics), so the back button closes
// it as you'd expect on a phone, and switching tabs doesn't add to history.
type DetailsTab = "details" | "styling" | "analytics"

const DETAILS_TABS: { key: DetailsTab; label: string }[] = [
  { key: "details", label: "DETAILS" },
  { key: "styling", label: "STYLING" },
  { key: "analytics", label: "ANALYTICS" },
]

// pushState and replaceState don't fire an event of their own.
const HASH_CHANGED = "wardrober:piece-hash"

function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange)
  window.addEventListener("hashchange", onChange)
  window.addEventListener(HASH_CHANGED, onChange)
  return () => {
    window.removeEventListener("popstate", onChange)
    window.removeEventListener("hashchange", onChange)
    window.removeEventListener(HASH_CHANGED, onChange)
  }
}
const currentHash = () => window.location.hash.slice(1)
const pageAddress = () => `${window.location.pathname}${window.location.search}`

// Next.js keeps its own copy of the address, and syncs it from a pushState or
// replaceState whose state isn't one of its own, so neither is passed
// window.history.state.
function showDetails(tab: DetailsTab) {
  const address = `${pageAddress()}#${tab}`
  if (DETAILS_TABS.some((entry) => `#${entry.key}` === window.location.hash)) {
    window.history.replaceState({ pieceDetails: window.history.state?.pieceDetails === true }, "", address)
  } else {
    window.history.pushState({ pieceDetails: true }, "", address)
  }
  window.dispatchEvent(new Event(HASH_CHANGED))
}

function hideDetails() {
  // Opened from this page: step back to before it was. Opened by the address
  // (a reload, or a link), there's nothing on this page to step back to.
  if (window.history.state?.pieceDetails === true) {
    window.history.back()
    return
  }
  window.history.replaceState({}, "", pageAddress())
  window.dispatchEvent(new Event(HASH_CHANGED))
}

type ClosetPiece = FunctionReturnType<typeof api.items.getAllItems>[number]

// A piece from the closet, as a tile that opens its page. `named` adds its
// name under it.
function PieceTile({ piece, named = false }: { piece: ClosetPiece; named?: boolean }) {
  const label = piece.name ?? piece.code
  return (
    <Link href={`/item/${piece._id}`} title={label} className="group flex min-w-0 flex-col gap-1.5 lg:gap-[8px]">
      <span className="flex aspect-square items-center justify-center overflow-hidden rounded-xl border border-black/10 bg-neutral-50 p-2 transition-colors group-hover:border-black/30 lg:aspect-[5/4] lg:rounded-[8px] lg:p-[10px] dark:border-white/10 dark:bg-neutral-900 dark:group-hover:border-white/30">
        {piece.frontImageUrl ? (
          <img
            src={piece.frontImageUrl}
            alt={label}
            className="h-full w-full object-contain"
            style={piece.needsFlip ? { transform: "scaleX(-1)" } : undefined}
          />
        ) : (
          <span className="text-[10px] tracking-widest text-black/30 dark:text-white/30">{piece.code}</span>
        )}
      </span>
      {named && <span className="truncate text-[11px] text-black/55 lg:text-[12px] dark:text-white/55">{label}</span>}
    </Link>
  )
}

// One line of a PIECE DETAILS list: what it is on the left, the value on
// the right.
function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 border-b border-black/10 py-3.5 text-[14px] lg:py-[15px] lg:text-[15px] dark:border-white/10">
      <dt className="shrink-0 text-black/50 dark:text-white/50">{label}</dt>
      <dd className="min-w-0 text-right">{value}</dd>
    </div>
  )
}

const detailsHeading = "text-[12px] font-medium tracking-[0.25em] lg:text-[13px]"
const detailsNote = "text-[13px] text-black/40 lg:text-[14px] dark:text-white/40"

function ChevronIcon({ direction, className }: { direction: "left" | "right"; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d={direction === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
    </svg>
  )
}

// The bars beside PIECE ANALYTICS.
function BarsIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      className={className}
      aria-hidden
    >
      <path d="M5 20v-6M10 20V6M15 20v-9M20 20v-4" />
    </svg>
  )
}

// For a column that scrolls on its own: marks it data-more while there's
// more of it below, which fades its foot (.fade-more in app/globals.css), so
// a column cut off by the edge of the photo card reads as one that goes on.
// A ref callback; React runs what it returns when the column goes.
function fadeWhenMoreBelow(column: HTMLElement | null) {
  if (!column) return
  const update = () =>
    column.toggleAttribute("data-more", column.scrollTop + column.clientHeight < column.scrollHeight - 2)
  // The column, and the one box holding everything in it, which grows with
  // whatever's added or opened inside.
  const resized = new ResizeObserver(update)
  resized.observe(column)
  if (column.firstElementChild) resized.observe(column.firstElementChild)
  column.addEventListener("scroll", update, { passive: true })
  update()
  return () => {
    resized.disconnect()
    column.removeEventListener("scroll", update)
  }
}

// How strong a colour pairing is, in words, for the COLOR row.
function pairWords(tier?: string): string {
  return tier ? `${tier.toLowerCase()} pair` : "pairs with it"
}

function ItemDetailPageContent() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const id = params.id as Id<"items">
  const previewImageUrl = searchParams.get("img")

  const item = useDeviceQuery(api.items.getItem, { id })
  const analyzeItem = useDeviceAction(api.analyze.analyzeItem)
  const deleteItem = useDeviceMutation(api.items.deleteItem)
  const updateItem = useDeviceMutation(api.items.updateItem)
  const generateUploadUrl = useDeviceMutation(api.items.generateUploadUrl)
  const enhancePhoto = useDeviceAction(api.enhance.enhancePhoto)
  const setEnhancedPhoto = useDeviceMutation(api.items.setEnhancedPhoto)
  const showPhotoVersion = useDeviceMutation(api.items.showPhotoVersion)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  // Which photo the card shows (front, then back), and a swipe across it.
  const [photoIndex, setPhotoIndex] = useState(0)
  const photoSwipe = useRef<{ x: number; pointer: number } | null>(null)
  // The dot named beside COLOR on a phone.
  const [activeDot, setActiveDot] = useState(0)
  const allItems = useDeviceQuery(api.items.getAllItems)

  // The wide layout's scale and size (see DESIGN_WIDTH).
  const width = useSyncExternalStore(subscribeToResize, windowWidth, () => DESIGN_WIDTH)
  const height = useSyncExternalStore(subscribeToResize, windowHeight, () => 900)
  const scale = Math.max(
    MIN_SCALE,
    Math.min(MAX_SCALE, width / DESIGN_WIDTH, (height - HEADER_HEIGHT) / (DESIGN_HEIGHT - HEADER_HEIGHT))
  )
  const canvasWidth = Math.min(DESIGN_WIDTH, width / scale)
  const canvasHeight = Math.max(DESIGN_HEIGHT - HEADER_HEIGHT, Math.floor((height - HEADER_HEIGHT) / scale))
  // The photo card fills its column. Given more height than the design has,
  // it's never much taller than wide; in a narrow window it keeps the
  // design's height, for the details beside it, and is taller than wide.
  const cardHeight = Math.round(
    Math.min(
      canvasHeight - PAD_Y,
      Math.max(((canvasWidth - 2 * PAD_X - GAP) / 2) * 1.06, DESIGN_HEIGHT - HEADER_HEIGHT - PAD_Y)
    )
  )

  // PIECE DETAILS, when open, and on which tab.
  const hash = useSyncExternalStore(subscribeToHash, currentHash, () => "")
  const openTab = DETAILS_TABS.find((tab) => tab.key === hash)?.key ?? null
  const detailsOpen = openTab !== null

  // EDIT menu state — mirrors the Add Item form's fields (CATEGORY, TYPE,
  // NAME, PHOTOS, MATERIAL/SILHOUETTE/ITEM VALUE), plus COLOR(S) and
  // TONE (PRIMARY) which Add Item doesn't have. Pre-filled from the current
  // item each time the menu opens. editColors is ordered most-to-least
  // prominent — click order determines that order (see toggleEditColor
  // below).
  const [showEditForm, setShowEditForm] = useState(false)
  const [editCategory, setEditCategory] = useState<Category>("SHIRTS")
  const [editSubcategory, setEditSubcategory] = useState<string>(subcategoryOptions.SHIRTS[0])
  const [editName, setEditName] = useState("")
  const [editColors, setEditColors] = useState<{ name: string; hex: string }[]>([])
  const [editColorShade, setEditColorShade] = useState<string>("")
  const [editFrontImageFile, setEditFrontImageFile] = useState<File | null>(null)
  const [editBackImageFile, setEditBackImageFile] = useState<File | null>(null)
  const [editFrontPreviewUrl, setEditFrontPreviewUrl] = useState<string | null>(null)
  const [editBackPreviewUrl, setEditBackPreviewUrl] = useState<string | null>(null)
  const [editMaterialHint, setEditMaterialHint] = useState("")
  const [editSilhouetteHint, setEditSilhouetteHint] = useState("")
  const [editItemValue, setEditItemValue] = useState("")
  const [editBrand, setEditBrand] = useState("")
  const [editSize, setEditSize] = useState("")
  // Manual override for the AI's footwear orientation guess (needsFlip) —
  // only ever meaningful while editCategory is SHOES (FOOTWEAR), gated in
  // the JSX below. AI left/right detection is never going to be perfectly
  // reliable, so this is the reliable fallback: flip it by hand and it's
  // fixed for good, no re-analyze roulette required.
  const [editNeedsFlip, setEditNeedsFlip] = useState(false)
  // Fragrance notes, held as raw comma-separated text rather than string[]
  // so typing "bergamot, " mid-entry doesn't get eagerly split into an empty
  // second note and fight the cursor. Parsed on save (see parseNoteList).
  const [editNotesTop, setEditNotesTop] = useState("")
  const [editNotesMiddle, setEditNotesMiddle] = useState("")
  const [editNotesBase, setEditNotesBase] = useState("")
  const [isSavingEdit, setIsSavingEdit] = useState(false)
  // Whether newly chosen photos get the AI clean-up on SAVE — the edit menu's
  // twin of ENHANCE PHOTOS in the Add Item form, and on by default like it.
  const [editEnhance, setEditEnhance] = useState(true)
  // The per-photo controls under each preview act straight away rather than
  // on SAVE (see PhotoVersionControls), so each side tracks its own work.
  const [photoBusy, setPhotoBusy] = useState<Record<PhotoSide, boolean>>({ front: false, back: false })
  const [photoError, setPhotoError] = useState<Record<PhotoSide, string | null>>({ front: null, back: null })

  // While the real item is still loading, fall back to the image URL passed
  // in from the grid tile so the shared-element morph has something to
  // match against right away. Once the Convex query resolves, item.frontImageUrl
  // takes over (it'll be the same image, just from the authoritative source).
  const displayImageUrl = item?.frontImageUrl ?? previewImageUrl ?? undefined

  // Carries this item's essentials back to the grid page so it can render a
  // stand-in tile immediately (before its own item list has reloaded),
  // giving the reverse shared-element morph something to match against
  // instead of flashing an empty grid.
  const backHint = item
    ? encodeURIComponent(
        JSON.stringify({
          id,
          code: item.code,
          name: item.name ?? null,
          category: item.category,
          img: displayImageUrl ?? null,
        })
      )
    : null

  const closeHref = item ? `/?category=${item.category}&back=${backHint}` : "/"

  // What color(s) currently determine every colors displayed — a legacy
  // single-color item just shows that one color. Falls back to the old
  // primaryColor field when `colors` hasn't been set yet, so nothing
  // already-saved disappears.
  const displayColors = item
    ? item.colors && item.colors.length > 0
      ? item.colors
      : item.primaryColor
        ? [item.primaryColor]
        : []
    : []

  // The card's photos: the front (or the closet tile's, while this loads),
  // then the back if there is one.
  const photos: { side: PhotoSide; url: string }[] = []
  if (displayImageUrl) photos.push({ side: "front", url: displayImageUrl })
  if (item?.backImageUrl) photos.push({ side: "back", url: item.backImageUrl })
  const shownPhoto = Math.min(photoIndex, Math.max(0, photos.length - 1))

  function handlePhotoPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    photoSwipe.current = { x: e.clientX, pointer: e.pointerId }
  }

  function handlePhotoPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const start = photoSwipe.current
    photoSwipe.current = null
    if (!start || start.pointer !== e.pointerId || photos.length < 2) return
    const dx = e.clientX - start.x
    if (Math.abs(dx) < 40) return
    setPhotoIndex(Math.max(0, Math.min(photos.length - 1, shownPhoto + (dx < 0 ? 1 : -1))))
  }

  // The chips under the name: the silhouette, a phrase at a time, then the
  // material.
  const chips = item
    ? [...(item.silhouette ?? "").split(","), item.material ?? ""].map((part) => part.trim()).filter(Boolean)
    : []

  // STYLE WITH → From your wardrobe: the closet's other kinds of piece in any
  // of this one's complementary colours. The strongest pairings come first,
  // and one of each kind before any second of a kind, so four tiles show
  // four different things where the closet allows.
  const tierRank: Record<string, number> = { EXCELLENT: 3, STRONG: 2, GOOD: 1 }
  const pairingColors = new Map(
    (item?.complementaryColors ?? []).map((color) => [color.name.toUpperCase(), tierRank[color.tier ?? ""] ?? 1])
  )
  const scoredPairs = (allItems ?? [])
    .filter(
      (other) =>
        item &&
        other._id !== item._id &&
        other.category !== item.category &&
        !isFragrance(other.category, other.subcategory)
    )
    .map((other) => {
      const colors = other.colors?.length ? other.colors : other.primaryColor ? [other.primaryColor] : []
      return { other, score: Math.max(0, ...colors.map((color) => pairingColors.get(color.name.toUpperCase()) ?? 0)) }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
  const pairedKinds = new Set<string>()
  const firstOfKind: typeof scoredPairs = []
  const moreOfKind: typeof scoredPairs = []
  for (const entry of scoredPairs) {
    if (pairedKinds.has(entry.other.category)) moreOfKind.push(entry)
    else {
      pairedKinds.add(entry.other.category)
      firstOfKind.push(entry)
    }
  }
  const wardrobePairs = [...firstOfKind, ...moreOfKind].map((entry) => entry.other)
  const pairColors = item?.complementaryColors ?? []
  const fragrance = item ? isFragrance(item.category, item.subcategory) : false

  // COLOR on a phone: the piece's own colours, ringed when picked, then the
  // colours that go with it, five dots in all. The picked one is named
  // beside COLOR; it starts on the piece's main colour.
  const colorDots = [
    ...displayColors.slice(0, 3).map((color, index) => ({
      hex: index === 0 ? shadeHex(color.hex, item?.colorShade) : color.hex,
      words: colorWords(color.name, index === 0 ? item?.colorShade : undefined),
    })),
    ...pairColors
      .slice(0, Math.max(0, 5 - Math.min(3, displayColors.length)))
      .map((color) => ({ hex: color.hex, words: `${titleCase(color.name)} · ${pairWords(color.tier)}` })),
  ]
  const shownDot = Math.min(activeDot, colorDots.length - 1)

  // BUILD OUTFIT WITH THIS PIECE is for the pieces the outfit builder has a
  // row for.
  const inBuilder = item
    ? ["SHIRTS", "PANTS", "SHOES", "OUTERWEAR"].includes(item.category) ||
      (item.category === "ACCESSORIES" && ["HATS", "JEWELRY", "BAGS"].includes(item.subcategory ?? ""))
    : false

  // Options offered in the EDIT menu's COLOR(S) picker: the shared palette
  // plus whatever's category-specific for the category currently selected
  // in the form, plus (if it's not already in either list) any color this
  // item already has — so opening/saving the edit form without touching
  // color can't silently drop something set outside the fixed palette
  // (e.g. by AI analysis).
  const existingItemColors =
    item?.colors && item.colors.length > 0
      ? item.colors
      : item?.primaryColor
        ? [item.primaryColor]
        : []
  const baseColorOptions = [...colorOptions, ...(categoryColorOptions[editCategory] ?? [])]
  const editColorOptions = [
    ...baseColorOptions,
    ...existingItemColors.filter((c) => !baseColorOptions.some((o) => o.name === c.name)),
  ]

  // ESC closes whichever layer is "on top": the delete confirmation first,
  // then the edit menu, then PIECE DETAILS, and only falls through to
  // leaving the page entirely if none of those are open. Computed above the
  // `item === null` early return below since hooks can't be called
  // conditionally.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      if (showDeleteConfirm) {
        setShowDeleteConfirm(false)
      } else if (showEditForm) {
        setShowEditForm(false)
      } else if (detailsOpen) {
        hideDetails()
      } else {
        router.push(closeHref)
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [showDeleteConfirm, showEditForm, detailsOpen, closeHref, router])

  // Live preview URLs for the edit menu's photo inputs, same pattern as the
  // Add Item form in app/page.tsx.
  useEffect(() => {
    if (!editFrontImageFile) {
      setEditFrontPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(editFrontImageFile)
    setEditFrontPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [editFrontImageFile])

  useEffect(() => {
    if (!editBackImageFile) {
      setEditBackPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(editBackImageFile)
    setEditBackPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [editBackImageFile])

  function openEditForm() {
    if (!item) return
    setEditCategory(item.category as Category)
    setEditSubcategory(item.subcategory ?? subcategoryOptions[item.category as Category][0])
    setEditName(item.name ?? "")
    setEditColors(
      item.colors && item.colors.length > 0
        ? item.colors
        : item.primaryColor
          ? [item.primaryColor]
          : []
    )
    setEditColorShade(item.colorShade ?? "")
    setEditMaterialHint(item.materialHint ?? "")
    setEditSilhouetteHint(item.silhouetteHint ?? "")
    setEditItemValue(item.itemValue ?? "")
    setEditBrand(item.brand ?? "")
    setEditSize(item.size ?? "")
    setEditNeedsFlip(item.needsFlip ?? false)
    setEditNotesTop((item.fragranceNotes?.top ?? []).join(", "))
    setEditNotesMiddle((item.fragranceNotes?.middle ?? []).join(", "))
    setEditNotesBase((item.fragranceNotes?.base ?? []).join(", "))
    setEditFrontImageFile(null)
    setEditBackImageFile(null)
    setEditEnhance(true)
    setPhotoError({ front: null, back: null })
    setShowEditForm(true)
  }

  // Clicking an unselected color appends it (making it the least prominent
  // so far); clicking a selected one removes it. The resulting array order
  // is what gets saved as the most-to-least-prominent order.
  function toggleEditColor(color: { name: string; hex: string }) {
    setEditColors((prev) => {
      const exists = prev.some((c) => c.name === color.name)
      if (exists) return prev.filter((c) => c.name !== color.name)
      return [...prev, color]
    })
  }

  async function handleAnalyze() {
    setIsAnalyzing(true)
    try {
      await analyzeItem({ id })
    } catch (err) {
      console.error(err)
      alert("Analysis failed — check the terminal running npx convex dev for details.")
    } finally {
      setIsAnalyzing(false)
    }
  }

  async function handleDelete() {
    if (!item) return
    setIsDeleting(true)
    try {
      await deleteItem({ id })
      router.push(`/?category=${item.category}`)
    } catch (err) {
      console.error(err)
      alert("Delete failed — check the terminal running npx convex dev for details.")
      setIsDeleting(false)
    }
  }

  // Cleans up the photo that's already saved on one side, from its plain
  // original when it has one — a second clean-up starts from the real photo,
  // never from the first clean-up's output — and puts the result on show.
  async function handleEnhanceSaved(side: PhotoSide) {
    if (!item) return
    const source =
      side === "front"
        ? (item.frontOriginalImageUrl ?? item.frontImageUrl)
        : (item.backOriginalImageUrl ?? item.backImageUrl)
    if (!source) return
    setPhotoBusy((prev) => ({ ...prev, [side]: true }))
    setPhotoError((prev) => ({ ...prev, [side]: null }))
    try {
      const enhancedImageId = await enhanceSavedPhoto(source, {
        category: editCategory,
        subcategory: editSubcategory,
        enhancePhoto,
        generateUploadUrl,
      })
      await setEnhancedPhoto({ id, side, enhancedImageId })
    } catch (err) {
      // Read the message out before the updater closes over it: capturing a
      // catch binding inside a closure trips an invariant in the React
      // Compiler, which then skips linting this whole component.
      const message = err instanceof Error ? err.message : String(err)
      setPhotoError((prev) => ({ ...prev, [side]: message }))
    }
    // After the try rather than in a finally: the catch above never rethrows,
    // so this always runs, and the React Compiler can't yet handle finally.
    setPhotoBusy((prev) => ({ ...prev, [side]: false }))
  }

  async function handleShowVersion(side: PhotoSide, version: "ORIGINAL" | "ENHANCED") {
    setPhotoError((prev) => ({ ...prev, [side]: null }))
    try {
      await showPhotoVersion({ id, side, version })
    } catch (err) {
      // Read the message out before the updater closes over it: capturing a
      // catch binding inside a closure trips an invariant in the React
      // Compiler, which then skips linting this whole component.
      const message = err instanceof Error ? err.message : String(err)
      setPhotoError((prev) => ({ ...prev, [side]: message }))
    }
  }

  // Splits a comma-separated note field into clean note names, dropping empty
  // fragments so a trailing comma or a double comma doesn't save a blank note.
  function parseNoteList(raw: string): string[] {
    return raw
      .split(",")
      .map((note) => note.trim().toLowerCase())
      .filter((note) => note.length > 0)
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!item) return

    const top = parseNoteList(editNotesTop)
    const middle = parseNoteList(editNotesMiddle)
    const base = parseNoteList(editNotesBase)
    // null (clear) only when ALL three are empty. A partially-filled pyramid
    // is still saved as-is, so you can fill in just the tier you know.
    const editedFragranceNotes =
      top.length === 0 && middle.length === 0 && base.length === 0
        ? null
        : { top, middle, base }

    setIsSavingEdit(true)
    try {
      const photoOptions = {
        enhance: editEnhance,
        category: editCategory,
        subcategory: editSubcategory,
        enhancePhoto,
        generateUploadUrl,
      }
      const front = editFrontImageFile ? await processPhoto(editFrontImageFile, photoOptions) : undefined
      const back = editBackImageFile ? await processPhoto(editBackImageFile, photoOptions) : undefined

      await updateItem({
        id,
        category: editCategory,
        subcategory: editSubcategory,
        name: editName || undefined,
        colors: editColors.length > 0 ? editColors : undefined,
        colorShade: editColorShade || undefined,
        frontImageId: front?.imageId,
        backImageId: back?.imageId,
        frontOriginalImageId: front?.originalImageId,
        frontEnhancedImageId: front?.enhancedImageId,
        backOriginalImageId: back?.originalImageId,
        backEnhancedImageId: back?.enhancedImageId,
        materialHint: editMaterialHint || undefined,
        silhouetteHint: editSilhouetteHint || undefined,
        itemValue: editItemValue || undefined,
        // Always sent, so emptying the field clears it.
        brand: editBrand,
        size: editSize,
        needsFlip: editCategory === "SHOES" ? editNeedsFlip : undefined,
        // Only sent for fragrances, so editing a shirt never touches this.
        // All three fields empty sends null, which clears stored notes — that
        // way emptying the fields is a real "remove these" action rather than
        // silently leaving the old pyramid in place.
        fragranceNotes: isFragrance(editCategory, editSubcategory)
          ? editedFragranceNotes
          : undefined,
      })

      setShowEditForm(false)
    } catch (err) {
      console.error(err)
      alert("Update failed — check the terminal running npx convex dev for details.")
    } finally {
      setIsSavingEdit(false)
    }
  }

  if (item === null) {
    return (
      <main className="min-h-screen bg-white text-black dark:bg-neutral-950 dark:text-white">
        <p className="p-8 text-sm text-black/40 dark:text-white/40">Item not found.</p>
      </main>
    )
  }

  return (
    <main
      className="flex h-dvh flex-col overflow-hidden bg-white text-black dark:bg-neutral-950 dark:text-white"
      style={
        {
          "--layout-width": `${Math.round(canvasWidth * scale)}px`,
          "--layout-gutter": `${Math.round(PAD_X * scale)}px`,
          "--canvas-width": `${canvasWidth}px`,
          "--canvas-height": `${canvasHeight}px`,
          "--card-height": `${cardHeight}px`,
          "--scale": scale,
        } as CSSProperties
      }
    >
      {/* Height is pinned explicitly rather than left to size itself from
          content, because this header's children (icon buttons) are shorter
          than the grid page's, so content-sizing makes the two pages' headers
          different heights — and they have to match, or the header visibly
          jumps during the shared-element transition between the pages.

          The grid header (app/page.tsx) is pinned to this SAME literal, so
          the only way they can drift apart is if someone edits one and not
          the other.

          On a wide screen the × and the edit and delete buttons line up with
          the edges of the layout below. On a phone it's the bar over the
          photo: ‹ back to the closet, and no title until PIECE DETAILS is
          open, when ‹ goes back to the piece. */}
      <header className="h-[72px] shrink-0">
        <div className="relative mx-auto flex h-full w-full items-center justify-between px-3 lg:max-w-[var(--layout-width)] lg:px-[var(--layout-gutter)]">
          {detailsOpen && (
            <button
              type="button"
              onClick={hideDetails}
              aria-label="Back to the piece"
              className="z-10 flex h-11 w-11 items-center justify-center text-black/70 hover:text-black lg:hidden dark:text-white/70 dark:hover:text-white"
            >
              <ChevronIcon direction="left" className="h-6 w-6" />
            </button>
          )}
          <Link
            href={closeHref}
            aria-label="Close"
            className={`z-10 h-11 w-11 items-center justify-center text-black/70 hover:text-black lg:-ml-3 dark:text-white/70 dark:hover:text-white ${
              detailsOpen ? "hidden lg:flex" : "flex"
            }`}
          >
            <ChevronIcon direction="left" className="h-6 w-6 lg:hidden" />
            <span aria-hidden className="hidden text-[22px] leading-none lg:inline">
              ×
            </span>
          </Link>

          <span
            className={`pointer-events-none absolute inset-x-0 text-center text-[12px] tracking-[0.2em] text-black/70 lg:text-[11px] lg:tracking-[0.3em] lg:text-black/50 dark:text-white/70 dark:lg:text-white/50 ${
              detailsOpen ? "" : "hidden lg:block"
            }`}
          >
            PIECE DETAILS
          </span>

          <div className="z-10 flex items-center lg:-mr-3 lg:gap-2">
            <button
              onClick={openEditForm}
              disabled={!item}
              aria-label="Edit item"
              className="flex h-11 w-11 items-center justify-center text-black/70 hover:text-black disabled:opacity-30 dark:text-white/70 dark:hover:text-white"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                className="h-5 w-5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487z"
                />
              </svg>
            </button>

            <button
              onClick={() => item && setShowDeleteConfirm(true)}
              disabled={!item}
              aria-label="Delete item"
              className="flex h-11 w-11 items-center justify-center text-black/70 hover:text-black disabled:opacity-30 dark:text-white/70 dark:hover:text-white"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                className="h-5 w-5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 7h12M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m-8 0v12a2 2 0 002 2h6a2 2 0 002-2V7H8z"
                />
              </svg>
            </button>
          </div>
        </div>
      </header>

      {/* A phone: the photo, then everything about the piece under it, in
          one scrolling page. A wide screen: the photo card on the left and
          the details on the right, laid out as on a 1440x829 window, and
          shrunk to fit a smaller one (see DESIGN_WIDTH). The lg: sizes inside
          are that window's pixels. */}
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto lg:flex lg:justify-center">
        <div className="mx-auto w-full max-w-[560px] lg:mx-0 lg:flex lg:h-[var(--canvas-height)] lg:w-[var(--canvas-width)] lg:max-w-none lg:shrink-0 lg:flex-col lg:px-[55px] lg:pb-16 lg:pt-6 lg:[zoom:var(--scale)]">
          {/* A window taller than the layout puts a third of the spare
              height above it and two thirds below, which reads as centred
              under the header without floating away from it. */}
          <div aria-hidden className="hidden lg:block lg:flex-1" />
          <div className="lg:grid lg:grid-cols-2 lg:gap-x-[60px]">
            {/* The photos: front, and back when there is one, one at a time.
                The bars at the bottom switch between them, and so does a
                swipe across the photo. A card on a wide screen; on a phone
                the photo sits on the page itself. */}
            <div
              onPointerDown={handlePhotoPointerDown}
              onPointerUp={handlePhotoPointerUp}
              onPointerCancel={() => {
                photoSwipe.current = null
              }}
              className="relative aspect-[4/3] max-h-[440px] w-full touch-pan-y select-none overflow-hidden lg:aspect-auto lg:h-[var(--card-height)] lg:max-h-none lg:rounded-[12px] lg:border lg:border-black/10 lg:bg-neutral-50 dark:lg:border-white/10 dark:lg:bg-[#141414]"
            >
              {photos.length > 1 && (
                <span className="absolute left-[27px] top-[24px] z-10 hidden text-[12px] tracking-[0.2em] text-black/45 lg:block dark:text-white/45">
                  {String(shownPhoto + 1).padStart(2, "0")} / {String(photos.length).padStart(2, "0")}
                </span>
              )}

              {photos.length === 0 ? (
                <span className="absolute inset-0 flex items-center justify-center text-xs tracking-widest text-black/20 dark:text-white/20">
                  {item ? categoryDisplayName(item.category) : ""}
                </span>
              ) : (
                photos.map((photo, index) => {
                  const image = (
                    <div
                      className={`absolute inset-0 flex items-center justify-center px-[12%] pb-[12%] pt-[2%] transition-opacity duration-300 lg:p-[12%] ${
                        index === shownPhoto ? "opacity-100" : "pointer-events-none opacity-0"
                      }`}
                    >
                      {/* Footwear gets a horizontal flip when needsFlip was set
                          by the AI analysis, so every shoe reads as pointing
                          right — the same flip as its closet tile. */}
                      {/* 10% over the space it's given: only its own
                          transparent margin (12% all round, from
                          cropToContent) goes past it. */}
                      <img
                        src={photo.url}
                        alt={`${item?.name ?? item?.code ?? "Item"}${photo.side === "back" ? " (back)" : ""}`}
                        draggable={false}
                        className="h-full w-full scale-110 object-contain"
                        style={photo.side === "front" && item?.needsFlip ? { transform: "scaleX(-1)" } : undefined}
                      />
                    </div>
                  )
                  // The front photo is the one the closet tile morphs into.
                  return photo.side === "front" ? (
                    <ViewTransition key={photo.side} name={`item-image-${id}`}>
                      {image}
                    </ViewTransition>
                  ) : (
                    <div key={photo.side}>{image}</div>
                  )
                })
              )}

              {photos.length > 1 && (
                <div className="absolute inset-x-0 bottom-1 z-10 flex justify-center gap-1 lg:bottom-[30px] lg:gap-[3px]">
                  {photos.map((photo, index) => (
                    <button
                      key={photo.side}
                      type="button"
                      onClick={() => setPhotoIndex(index)}
                      aria-label={`Show the ${photo.side} photo`}
                      aria-pressed={index === shownPhoto}
                      className="flex h-6 items-center px-1 lg:h-[24px] lg:px-[4px]"
                    >
                      <span
                        className={`block h-[3px] w-7 rounded-full transition-colors duration-200 lg:h-[4px] lg:w-[56px] ${
                          index === shownPhoto ? "bg-black dark:bg-white" : "bg-black/20 dark:bg-white/25"
                        }`}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="min-w-0 lg:relative lg:h-[var(--card-height)]">
              {/* Everything about the piece. On a wide screen it scrolls on
                  its own when it's longer than the photo card (a fragrance's
                  notes, say), and the actions sit at its foot. On a phone it
                  stays under PIECE DETAILS, which covers it. */}
              <div
                ref={fadeWhenMoreBelow}
                inert={detailsOpen}
                className={`no-scrollbar fade-more lg:h-full lg:overflow-y-auto ${detailsOpen ? "lg:hidden" : ""}`}
              >
                <div className="flex min-h-full flex-col px-6 pb-[calc(2.5rem+env(safe-area-inset-bottom))] pt-2 lg:px-0 lg:pb-[2px] lg:pt-[16px]">
                  <p className="text-[11px] uppercase tracking-[0.22em] text-black/45 lg:text-[13px] lg:tracking-[0.26em] dark:text-white/45">
                    {item ? (
                      <>
                        {categoryDisplayName(item.category)}
                        {item.subcategory ? ` / ${item.subcategory}` : ""}
                      </>
                    ) : (
                      "···"
                    )}
                  </p>
                  <h1 className="mt-2 text-[26px] font-medium leading-[1.18] lg:mt-[10px] lg:text-[34px] lg:leading-[1.17]">
                    {item ? item.name ?? item.code : "···"}
                  </h1>

                  {/* The brand, when analysis found one or it was set by hand. */}
                  {item?.brand && (
                    <p className="mt-2 text-[11px] uppercase tracking-[0.16em] text-black/50 lg:mt-[12px] lg:text-[14px] lg:tracking-[0.07em] lg:text-black/55 dark:text-white/50 dark:lg:text-white/55">
                      {item.brand}
                    </p>
                  )}

                  {item && fragrance ? (
                    // A fragrance's notes, performance and when to wear it, in
                    // place of the garment's chips and colours, none of which
                    // describe a scent.
                    <div className="mt-7 lg:mt-[26px]">
                      <FragrancePanel
                        notes={item.fragranceNotes}
                        projection={item.projection}
                        longevity={item.longevity}
                        whenToApply={item.whenToApply}
                        analyzed={item.analyzedAt !== undefined}
                      />
                      {!item.analyzedAt && (
                        <button
                          onClick={handleAnalyze}
                          disabled={isAnalyzing}
                          className="mt-6 rounded-full bg-black px-5 py-2.5 text-[10px] tracking-[0.2em] text-white disabled:opacity-50 lg:rounded-[6px] lg:px-[18px] lg:py-[11px] lg:text-[12px] dark:bg-white dark:text-black"
                        >
                          {isAnalyzing ? "ANALYZING..." : "ANALYZE WITH AI"}
                        </button>
                      )}
                    </div>
                  ) : (
                    item && (
                      <>
                        {/* Silhouette, a phrase at a time, then material: "wide,
                            full length" and "denim" read WIDE · FULL LENGTH ·
                            DENIM. Pills on a phone, as its mockup has them.
                            Until it's analyzed, the button to do that. */}
                        {chips.length > 0 ? (
                          <div className="mt-5 flex flex-wrap gap-2 lg:mt-[22px] lg:gap-[12px]">
                            {chips.map((chip, index) => (
                              <span
                                key={index}
                                className="rounded-full border border-black/20 px-3.5 py-[7px] text-[10.5px] uppercase tracking-[0.1em] text-black/80 lg:rounded-[8px] lg:border-black/15 lg:bg-black/[0.03] lg:px-[22px] lg:py-[10px] lg:text-[12px] lg:tracking-[0.12em] dark:border-white/25 dark:text-white/85 dark:lg:border-white/15 dark:lg:bg-white/[0.05]"
                              >
                                {chip}
                              </span>
                            ))}
                          </div>
                        ) : (
                          !item.analyzedAt && (
                            <button
                              onClick={handleAnalyze}
                              disabled={isAnalyzing}
                              className="mt-5 self-start rounded-full bg-black px-5 py-2.5 text-[10px] tracking-[0.2em] text-white disabled:opacity-50 lg:mt-[22px] lg:rounded-[6px] lg:px-[18px] lg:py-[11px] lg:text-[12px] dark:bg-white dark:text-black"
                            >
                              {isAnalyzing ? "ANALYZING..." : "ANALYZE WITH AI"}
                            </button>
                          )
                        )}

                        {/* A phone's COLOR row (see colorDots). */}
                        {colorDots.length > 0 && (
                          <div className="mt-7 lg:hidden">
                            <p className="flex items-baseline gap-3">
                              <span className="text-[11px] tracking-[0.22em] text-black/70 dark:text-white/70">COLOR</span>
                              <span className="text-[12px] text-black/45 dark:text-white/45">{colorDots[shownDot].words}</span>
                            </p>
                            <div className="mt-3 flex flex-wrap gap-3.5">
                              {colorDots.map((dot, index) => (
                                <button
                                  key={index}
                                  type="button"
                                  onClick={() => setActiveDot(index)}
                                  aria-pressed={index === shownDot}
                                  aria-label={dot.words}
                                  className={`h-7 w-7 rounded-full border border-black/15 dark:border-white/20 ${
                                    index === shownDot
                                      ? "ring-[1.5px] ring-black ring-offset-[3px] ring-offset-white dark:ring-white dark:ring-offset-neutral-950"
                                      : ""
                                  }`}
                                  style={{ backgroundColor: dot.hex }}
                                />
                              ))}
                            </div>
                          </div>
                        )}

                        {/* A wide screen's: the piece's colours in words. */}
                        {displayColors.length > 0 && (
                          <div className="hidden text-black/65 lg:mt-[16px] lg:flex lg:flex-wrap lg:items-center lg:gap-x-[18px] lg:gap-y-[8px] lg:text-[14px] dark:text-white/65">
                            {displayColors.map((color, index) => (
                              <span key={index} className="flex items-center gap-[9px]">
                                <span
                                  aria-hidden
                                  className="h-[20px] w-[20px] rounded-full border border-black/15 dark:border-white/25"
                                  style={{
                                    backgroundColor: index === 0 ? shadeHex(color.hex, item.colorShade) : color.hex,
                                  }}
                                />
                                {colorWords(color.name, index === 0 ? item.colorShade : undefined)}
                              </span>
                            ))}
                          </div>
                        )}

                        <hr className="mt-7 border-black/10 lg:mt-[26px] dark:border-white/10" />

                        {/* What to wear it with: on a wide screen the colours
                            that suit it and then the pieces in the closet in
                            those colours, strongest pairing first and one of each
                            kind before any seconds; on a phone just the pieces
                            (its colours are in the COLOR row). VIEW ALL opens
                            STYLING. */}
                        <section aria-labelledby="style-with" className="mt-6 lg:mt-[24px]">
                          <div className="flex items-center justify-between">
                            <h2 id="style-with" className="text-[12px] font-medium tracking-[0.25em] lg:text-[14px] lg:tracking-[0.26em]">
                              STYLE WITH
                            </h2>
                            {pairColors.length > 0 && (
                              <button
                                type="button"
                                onClick={() => showDetails("styling")}
                                className="flex items-center gap-1 text-[11px] tracking-[0.16em] text-black/55 transition-colors hover:text-black lg:hidden dark:text-white/55 dark:hover:text-white"
                              >
                                VIEW ALL
                                <ChevronIcon direction="right" className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          {pairColors.length > 0 ? (
                            <>
                              <p className="hidden text-black/50 lg:mt-[14px] lg:block lg:text-[13px] dark:text-white/50">
                                Complementary colors
                              </p>
                              <div className="hidden lg:mt-[12px] lg:flex lg:flex-wrap lg:gap-[13px]">
                                {pairColors.map((color, index) => (
                                  <span
                                    key={index}
                                    title={color.tier ? `${color.name} · ${color.tier}` : color.name}
                                    className="block h-[34px] w-[34px] rounded-full border border-black/15 dark:border-white/15"
                                    style={{ backgroundColor: color.hex }}
                                  />
                                ))}
                              </div>
                              {allItems !== undefined && (
                                <>
                                  <div className="hidden lg:mt-[22px] lg:flex lg:items-baseline lg:justify-between">
                                    <p className="text-[13px] text-black/50 dark:text-white/50">From your wardrobe</p>
                                    <button
                                      type="button"
                                      onClick={() => showDetails("styling")}
                                      className="text-[12px] tracking-[0.2em] text-black/50 transition-colors hover:text-black dark:text-white/50 dark:hover:text-white"
                                    >
                                      VIEW ALL ›
                                    </button>
                                  </div>
                                  {wardrobePairs.length > 0 ? (
                                    <div className="mt-4 grid grid-cols-4 gap-2.5 lg:mt-[12px] lg:gap-[15px]">
                                      {wardrobePairs.slice(0, 4).map((piece) => (
                                        <PieceTile key={piece._id} piece={piece} />
                                      ))}
                                    </div>
                                  ) : (
                                    <p className={`mt-3 lg:mt-[10px] ${detailsNote}`}>
                                      Nothing in your closet in these colors yet.
                                    </p>
                                  )}
                                </>
                              )}
                            </>
                          ) : (
                            <p className={`mt-3 lg:mt-[14px] ${detailsNote}`}>
                              {item.analyzedAt ? "No colors to pair it with yet." : "Not analyzed yet."}
                            </p>
                          )}
                        </section>
                      </>
                    )
                  )}

                  {/* The actions: at the foot of the column on a wide screen,
                      under the rest on a phone. */}
                  <div className="mt-8 flex flex-col lg:mt-auto lg:pt-[28px]">
                    {item && inBuilder && (
                      <Link
                        href={`/outfits/new?with=${id}`}
                        aria-label="BUILD OUTFIT WITH THIS PIECE"
                        className="relative flex h-12 w-full items-center justify-center rounded-full bg-black text-[12px] tracking-[0.25em] text-white transition-opacity hover:opacity-90 lg:h-[52px] lg:rounded-[7px] lg:text-[14px] lg:tracking-[0.28em] dark:bg-[#e9e8e3] dark:text-black"
                      >
                        <span className="lg:hidden">BUILD OUTFIT</span>
                        <span className="hidden lg:inline">BUILD OUTFIT WITH THIS PIECE</span>
                        <ChevronIcon direction="right" className="absolute right-5 h-4 w-4 lg:hidden" />
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => showDetails("analytics")}
                      disabled={!item}
                      className="mt-5 flex items-center justify-center gap-2 self-center text-[11px] tracking-[0.2em] text-black/50 transition-colors hover:text-black disabled:opacity-30 lg:mt-[20px] lg:gap-[9px] lg:text-[12px] dark:text-white/50 dark:hover:text-white"
                    >
                      <BarsIcon className="h-4 w-4 lg:h-[16px] lg:w-[16px]" />
                      <span>
                        <span className="hidden lg:inline">VIEW </span>PIECE ANALYTICS
                      </span>
                      <ChevronIcon direction="right" className="h-3.5 w-3.5 lg:h-[14px] lg:w-[14px]" />
                    </button>
                  </div>
                </div>
              </div>

              {/* PIECE DETAILS: over the page on a phone, under the header;
                  in place of the column above on a wide screen. */}
              {detailsOpen && item && (
                <section
                  aria-label="Piece details"
                  className="piece-details-in fixed inset-x-0 bottom-0 top-[72px] z-30 flex flex-col bg-white lg:absolute lg:inset-0 lg:z-auto lg:bg-transparent dark:bg-neutral-950 dark:lg:bg-transparent"
                >
                  <div className="mx-auto flex w-full max-w-[560px] items-center gap-3 px-5 pt-2 lg:max-w-none lg:gap-[12px] lg:px-0 lg:pt-[8px]">
                    <button
                      type="button"
                      onClick={hideDetails}
                      aria-label="Back to the piece"
                      className="hidden h-[46px] w-[46px] shrink-0 items-center justify-center rounded-full border border-black/15 text-black/70 transition-colors hover:text-black lg:flex dark:border-white/15 dark:text-white/70 dark:hover:text-white"
                    >
                      <ChevronIcon direction="left" className="h-5 w-5" />
                    </button>
                    <div
                      role="tablist"
                      aria-label="Piece details"
                      className="flex flex-1 rounded-full border border-black/15 p-1 dark:border-white/15"
                    >
                      {DETAILS_TABS.map((tab) => (
                        <button
                          key={tab.key}
                          type="button"
                          role="tab"
                          id={`piece-tab-${tab.key}`}
                          aria-selected={openTab === tab.key}
                          aria-controls="piece-tabpanel"
                          onClick={() => showDetails(tab.key)}
                          className={`h-10 flex-1 rounded-full border text-[11px] tracking-[0.16em] transition-colors duration-200 lg:h-[44px] lg:text-[12px] ${
                            openTab === tab.key
                              ? "border-black/20 bg-black/[0.06] text-black dark:border-white/25 dark:bg-white/[0.1] dark:text-white"
                              : "border-transparent text-black/55 hover:text-black dark:text-white/55 dark:hover:text-white"
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    key={openTab}
                    ref={fadeWhenMoreBelow}
                    id="piece-tabpanel"
                    role="tabpanel"
                    aria-labelledby={`piece-tab-${openTab}`}
                    className="no-scrollbar fade-more mx-auto min-h-0 w-full max-w-[560px] flex-1 overflow-y-auto px-6 lg:max-w-none lg:px-0"
                  >
                    <div className="pb-[calc(2.5rem+env(safe-area-inset-bottom))] lg:pb-[24px]">
                      {openTab === "details" && (
                        <>
                          <h3 className={`mt-8 lg:mt-[30px] ${detailsHeading}`}>DETAILS</h3>
                          <dl className="mt-2 lg:mt-[6px]">
                            <DetailRow
                              label="Category"
                              value={`${titleCase(categoryDisplayName(item.category))}${
                                item.subcategory ? ` · ${titleCase(item.subcategory)}` : ""
                              }`}
                            />
                            {item.brand && <DetailRow label="Brand" value={item.brand} />}
                            {item.size && <DetailRow label="Size" value={item.size} />}
                            {fragrance ? (
                              <>
                                {item.projection && <DetailRow label="Projection" value={titleCase(item.projection)} />}
                                {item.longevity && <DetailRow label="Longevity" value={item.longevity.toLowerCase()} />}
                                {(["top", "middle", "base"] as const).map((tier) =>
                                  item.fragranceNotes?.[tier]?.length ? (
                                    <DetailRow
                                      key={tier}
                                      label={`${titleCase(tier)} notes`}
                                      value={titleCase(item.fragranceNotes[tier].join(", "))}
                                    />
                                  ) : null
                                )}
                              </>
                            ) : (
                              <>
                                {item.silhouette && <DetailRow label="Fit" value={titleCase(item.silhouette)} />}
                                {item.material && <DetailRow label="Material" value={titleCase(item.material)} />}
                                {displayColors.length > 0 && (
                                  <DetailRow
                                    label="Color"
                                    value={displayColors
                                      .map((color, index) => colorWords(color.name, index === 0 ? item.colorShade : undefined))
                                      .join(", ")}
                                  />
                                )}
                              </>
                            )}
                          </dl>

                          {!fragrance && (
                            <>
                              <h3 className={`mt-10 lg:mt-[36px] ${detailsHeading}`}>COLOR PAIRS</h3>
                              {pairColors.length > 0 ? (
                                <div className="mt-4 flex flex-wrap gap-3.5 lg:mt-[14px] lg:gap-[14px]">
                                  {pairColors.map((color, index) => (
                                    <span
                                      key={index}
                                      title={color.tier ? `${color.name} · ${color.tier}` : color.name}
                                      className="block h-8 w-8 rounded-full border border-black/15 lg:h-[34px] lg:w-[34px] dark:border-white/15"
                                      style={{ backgroundColor: color.hex }}
                                    />
                                  ))}
                                </div>
                              ) : (
                                <p className={`mt-3 ${detailsNote}`}>Not analyzed yet.</p>
                              )}

                              {pairColors.length > 0 && allItems !== undefined && (
                                <>
                                  <hr className="mt-8 border-black/10 lg:mt-[30px] dark:border-white/10" />
                                  <h3 className={`mt-7 lg:mt-[28px] ${detailsHeading}`}>PIECES TO PAIR</h3>
                                  {wardrobePairs.length > 0 ? (
                                    <div className="mt-4 grid grid-cols-4 gap-2.5 lg:mt-[14px] lg:gap-[15px]">
                                      {wardrobePairs.slice(0, 4).map((piece) => (
                                        <PieceTile key={piece._id} piece={piece} />
                                      ))}
                                    </div>
                                  ) : (
                                    <p className={`mt-3 ${detailsNote}`}>Nothing in your closet in these colors yet.</p>
                                  )}
                                </>
                              )}
                            </>
                          )}

                          {item.description && (
                            <>
                              <hr className="mt-8 border-black/10 lg:mt-[30px] dark:border-white/10" />
                              <h3 className={`mt-7 lg:mt-[28px] ${detailsHeading}`}>ABOUT</h3>
                              <p className="mt-3 text-[15px] leading-[1.6] text-black/75 lg:mt-[12px] lg:text-[16px] dark:text-white/80">
                                {item.description}
                              </p>
                            </>
                          )}
                        </>
                      )}

                      {openTab === "styling" &&
                        (fragrance ? (
                          <>
                            <h3 className={`mt-8 lg:mt-[30px] ${detailsHeading}`}>WHEN TO APPLY</h3>
                            {item.whenToApply ? (
                              <dl className="mt-2 lg:mt-[6px]">
                                {WHEN_TO_APPLY_CATEGORIES.map((category) => (
                                  <DetailRow
                                    key={category.key}
                                    label={titleCase(category.label)}
                                    value={(item.whenToApply?.[category.key] ?? []).join(" · ") || "—"}
                                  />
                                ))}
                              </dl>
                            ) : (
                              <p className={`mt-3 ${detailsNote}`}>Not analyzed yet.</p>
                            )}
                          </>
                        ) : (
                          <>
                            <h3 className={`mt-8 lg:mt-[30px] ${detailsHeading}`}>COLOR PAIRS</h3>
                            {pairColors.length > 0 ? (
                              <ul className="mt-2 lg:mt-[6px]">
                                {pairColors.map((color, index) => (
                                  <li
                                    key={index}
                                    className="flex items-center gap-3 border-b border-black/10 py-3 lg:gap-[14px] lg:py-[13px] dark:border-white/10"
                                  >
                                    <span
                                      aria-hidden
                                      className="h-6 w-6 shrink-0 rounded-full border border-black/15 lg:h-[26px] lg:w-[26px] dark:border-white/15"
                                      style={{ backgroundColor: color.hex }}
                                    />
                                    <span className="flex-1 text-[14px] lg:text-[15px]">{titleCase(color.name)}</span>
                                    {color.tier && (
                                      <span className="text-[10px] tracking-[0.2em] text-black/50 lg:text-[11px] dark:text-white/50">
                                        {color.tier}
                                      </span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className={`mt-3 ${detailsNote}`}>Not analyzed yet.</p>
                            )}

                            {pairColors.length > 0 && allItems !== undefined && (
                              <>
                                <h3 className={`mt-9 lg:mt-[34px] ${detailsHeading}`}>
                                  FROM YOUR WARDROBE
                                  {wardrobePairs.length > 0 && (
                                    <span className="ml-2 font-normal text-black/40 dark:text-white/40">{wardrobePairs.length}</span>
                                  )}
                                </h3>
                                {wardrobePairs.length > 0 ? (
                                  <div className="mt-4 grid grid-cols-3 gap-x-2.5 gap-y-4 sm:grid-cols-4 lg:mt-[14px] lg:gap-x-[15px] lg:gap-y-[18px]">
                                    {wardrobePairs.map((piece) => (
                                      <PieceTile key={piece._id} piece={piece} named />
                                    ))}
                                  </div>
                                ) : (
                                  <p className={`mt-3 ${detailsNote}`}>Nothing in your closet in these colors yet.</p>
                                )}
                              </>
                            )}
                          </>
                        ))}

                      {openTab === "analytics" && (
                        <>
                          <h3 className={`mt-8 lg:mt-[30px] ${detailsHeading}`}>ANALYTICS</h3>
                          <dl className="mt-2 lg:mt-[6px]">
                            <DetailRow label="Date added" value={formatDate(item.createdAt)} />
                            <DetailRow label="Times worn" value={item.timesWorn ?? 0} />
                            <DetailRow label="Item value" value={item.itemValue ?? "Not set"} />
                            <DetailRow label="Last analyzed" value={item.analyzedAt ? formatDate(item.analyzedAt) : "Not yet"} />
                          </dl>
                          {/* Runs analysis (again), e.g. after the prompt changes. */}
                          <button
                            type="button"
                            onClick={handleAnalyze}
                            disabled={isAnalyzing}
                            className="mt-6 h-11 w-full rounded-full border border-black/20 text-[11px] tracking-[0.2em] transition-colors hover:border-black/40 disabled:opacity-50 lg:mt-[24px] lg:h-[46px] lg:text-[12px] dark:border-white/20 dark:hover:border-white/40"
                          >
                            {item.analyzedAt
                              ? isAnalyzing
                                ? "RE-ANALYZING..."
                                : "RE-ANALYZE"
                              : isAnalyzing
                                ? "ANALYZING..."
                                : "ANALYZE WITH AI"}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </section>
              )}
            </div>
          </div>
          <div aria-hidden className="hidden lg:block lg:flex-[2]" />
        </div>
      </div>

      {/* Edit item overlay — a centered popup/modal (dimmed backdrop,
          click-outside-to-close, fade+scale entrance), and the same look as
          the closet's Add Item modal: a rounded card, small tracked labels
          over rounded fields, pills for the colours, a rounded ADDITIONAL
          DETAILS row, and SAVE and CANCEL as a pair along the bottom. Wider
          than Add Item, with the fields on the left and the photos on the
          right, since there's more of it. Clicking the dimmed backdrop
          closes it; clicking inside the card does not (the stopPropagation
          on the form). Still always mounted (rather than conditionally
          rendered) so it can fade/scale in and out instead of just popping. */}
      <div
        aria-hidden={!showEditForm}
        onClick={() => setShowEditForm(false)}
        className={`fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4 transition-opacity duration-200 ${
          showEditForm ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <form
          onSubmit={handleSaveEdit}
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-item-title"
          className={`flex max-h-full w-[860px] max-w-full flex-col gap-6 overflow-y-auto rounded-2xl bg-white p-5 text-black shadow-lg transition-all duration-200 ease-out sm:p-8 dark:bg-neutral-900 dark:text-white ${
            showEditForm ? "scale-100 opacity-100" : "scale-95 opacity-0"
          }`}
        >
          <h2 id="edit-item-title" className="text-xs tracking-widest">
            EDIT ITEM
          </h2>

          <div className="grid grid-cols-1 gap-6 text-[10px] tracking-widest text-black/60 md:grid-cols-2 md:gap-8 dark:text-white/60">
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3">
                <label className="flex min-w-0 flex-col gap-1.5">
                  CATEGORY
                  <select
                    value={editCategory}
                    onChange={(e) => {
                      const nextCategory = e.target.value as Category
                      setEditCategory(nextCategory)
                      setEditSubcategory(subcategoryOptions[nextCategory][0])
                    }}
                    className={editField}
                  >
                    {categories.map((category) => (
                      <option key={category} value={category}>
                        {categoryDisplayName(category)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex min-w-0 flex-col gap-1.5">
                  TYPE
                  <select value={editSubcategory} onChange={(e) => setEditSubcategory(e.target.value)} className={editField}>
                    {subcategoryOptions[editCategory].map((subcategory) => (
                      <option key={subcategory} value={subcategory}>
                        {subcategory}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1.5">
                NAME
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Grey Adidas Shirt"
                  className={editField}
                />
              </label>

              {/* Shown under the name and on PIECE DETAILS. Analysis fills
                  the brand in for footwear, hats and fragrances, and redoes
                  it when they're analyzed again; on anything else, what's
                  typed here stays. */}
              <div className="grid grid-cols-2 gap-3">
                <label className="flex min-w-0 flex-col gap-1.5">
                  BRAND
                  <input
                    value={editBrand}
                    onChange={(e) => setEditBrand(e.target.value)}
                    placeholder="Nike"
                    className={editField}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1.5">
                  SIZE
                  <input
                    value={editSize}
                    onChange={(e) => setEditSize(e.target.value)}
                    placeholder="M"
                    className={editField}
                  />
                </label>
              </div>

              {/* COLOR(S) and TONE are hidden for fragrances. A perfume's
                  "color" is the bottle's, which says nothing about the scent
                  and isn't what the fragrance panel shows anyway.

                  The VALUES are still submitted unchanged on save: the state
                  stays prefilled from the item, and updateItem patches
                  `colors`/`colorShade` unconditionally, so sending undefined
                  here would clear them — and the grid tile still uses an
                  item's colors to render its silhouette. Hiding the control
                  is not the same as dropping the data.

                  A group rather than a label: a label holding buttons would
                  press the first of them (-) when its own text is clicked. */}
              {!isFragrance(editCategory, editSubcategory) && (
                <>
                  <div role="group" aria-labelledby="edit-colors" className="flex flex-col gap-1.5">
                    <span id="edit-colors">COLOR(S)</span>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditColors([])}
                        aria-pressed={editColors.length === 0}
                        aria-label="No colors"
                        className={`rounded-full border px-2.5 py-1 transition-colors duration-150 ${
                          editColors.length === 0 ? editPillOn : editPillOff
                        }`}
                      >
                        -
                      </button>
                      {editColorOptions.map((color) => {
                        const selectedIndex = editColors.findIndex((c) => c.name === color.name)
                        const isSelected = selectedIndex !== -1
                        return (
                          <button
                            key={color.name}
                            type="button"
                            onClick={() => toggleEditColor(color)}
                            aria-pressed={isSelected}
                            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors duration-150 ${
                              isSelected ? editPillOn : editPillOff
                            }`}
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-full border border-black/10 dark:border-white/10"
                              style={{ backgroundColor: color.hex }}
                            />
                            {color.name}
                            {isSelected && <span className="opacity-70">{selectedIndex + 1}</span>}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <label className="flex flex-col gap-1.5">
                    TONE (PRIMARY)
                    <select value={editColorShade} onChange={(e) => setEditColorShade(e.target.value)} className={editField}>
                      <option value="">-</option>
                      <option value="LIGHT">LIGHT</option>
                      <option value="DARK">DARK</option>
                    </select>
                  </label>
                </>
              )}

              {/* Manual flip override — only makes sense for footwear, so
                  it's gated on editCategory here rather than always shown.
                  Toggling it immediately mirrors the FRONT preview (see the
                  style prop on that image) so you can see the result before
                  saving, same as how the flip actually renders on the grid
                  tile and this page's own display image once saved. */}
              {editCategory === "SHOES" && (
                <EditSwitch label="FLIP IMAGE (FACE RIGHT)" checked={editNeedsFlip} onChange={setEditNeedsFlip} />
              )}

              {/* Hand-written note pyramid — fragrances only. A note pyramid
                  is a factual claim about a specific product that the AI can
                  get wrong, or now honestly decline to guess at (see
                  FRAGRANCE_GUIDANCE in convex/analyze.ts), so there has to be
                  a way to just type the right answer. Comma-separated to stay
                  a plain text field rather than a tag editor, matching how
                  every other field in this form works.

                  Worth knowing: a re-analysis DOES overwrite what you type
                  here, unlike NAME, which analysis leaves alone once set. */}
              {isFragrance(editCategory, editSubcategory) && (
                <div className="flex flex-col gap-4">
                  {([
                    ["TOP NOTES", editNotesTop, setEditNotesTop, "bergamot, lemon, cardamom"],
                    ["MIDDLE NOTES", editNotesMiddle, setEditNotesMiddle, "sage, juniper, geranium"],
                    ["BASE NOTES", editNotesBase, setEditNotesBase, "amberwood, tonka, vetiver"],
                  ] as const).map(([label, value, setValue, placeholder]) => (
                    <label key={label} className="flex flex-col gap-1.5">
                      {label}
                      <input
                        type="text"
                        value={value}
                        onChange={(e) => setValue(e.target.value)}
                        placeholder={placeholder}
                        className={editField}
                      />
                    </label>
                  ))}
                  <p className="text-black/35 dark:text-white/35">COMMA-SEPARATED · LEAVE ALL THREE EMPTY TO CLEAR</p>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-4">
              {/* The photos, each a rounded tile you tap to change, as the
                  Add Item modal's photo rows say. */}
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    {
                      side: "front",
                      title: "FRONT PHOTO",
                      preview: editFrontPreviewUrl ?? item?.frontImageUrl ?? null,
                      chosen: editFrontImageFile !== null,
                      choose: setEditFrontImageFile,
                      saved: item?.frontImageUrl,
                      version: item?.frontPhotoVersion ?? null,
                    },
                    {
                      side: "back",
                      title: "BACK PHOTO",
                      preview: editBackPreviewUrl ?? item?.backImageUrl ?? null,
                      chosen: editBackImageFile !== null,
                      choose: setEditBackImageFile,
                      saved: item?.backImageUrl,
                      version: item?.backPhotoVersion ?? null,
                    },
                  ] as const
                ).map((photo) => (
                  <div key={photo.side} className="flex min-w-0 flex-col gap-1.5">
                    <span>{photo.title}</span>
                    <label className="group block cursor-pointer overflow-hidden rounded-xl border border-black/10 transition-colors hover:border-black/30 has-[input:focus-visible]:border-black dark:border-white/10 dark:hover:border-white/30 dark:has-[input:focus-visible]:border-white">
                      {photo.preview ? (
                        <img
                          src={photo.preview}
                          alt={`${photo.chosen ? "New" : "Current"} ${photo.side} photo`}
                          className="aspect-square w-full bg-neutral-50 object-contain dark:bg-neutral-800"
                          style={
                            photo.side === "front" && editCategory === "SHOES" && editNeedsFlip
                              ? { transform: "scaleX(-1)" }
                              : undefined
                          }
                        />
                      ) : (
                        <span className="flex aspect-square w-full items-center justify-center bg-neutral-50 text-black/25 dark:bg-neutral-800 dark:text-white/25">
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="h-6 w-6"
                            aria-hidden
                          >
                            <path d="M3 8.5A1.5 1.5 0 014.5 7h2.3l1.4-2h7.6l1.4 2h2.3A1.5 1.5 0 0121 8.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z" />
                            <circle cx="12" cy="13" r="3.5" />
                          </svg>
                        </span>
                      )}
                      <span className="block border-t border-black/10 px-3 py-2 text-black/45 transition-colors group-hover:text-black dark:border-white/10 dark:text-white/45 dark:group-hover:text-white">
                        {photo.chosen ? "NEW · TAP TO CHANGE" : photo.preview ? "TAP TO CHANGE" : photo.side === "back" ? "OPTIONAL · TAP TO ADD" : "TAP TO ADD"}
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => photo.choose(e.target.files?.[0] ?? null)}
                        className="sr-only"
                      />
                    </label>
                    {!photo.chosen && photo.saved && (
                      <PhotoVersionControls
                        version={photo.version}
                        busy={photoBusy[photo.side]}
                        error={photoError[photo.side]}
                        onEnhance={() => handleEnhanceSaved(photo.side)}
                        onShow={(version) => handleShowVersion(photo.side, version)}
                      />
                    )}
                  </div>
                ))}
              </div>

              {/* Only when there's a new photo for it to apply to. */}
              {(editFrontImageFile || editBackImageFile) && (
                <EditSwitch label="ENHANCE NEW PHOTOS" checked={editEnhance} onChange={setEditEnhance} />
              )}

              {/* The Add Item modal's ADDITIONAL DETAILS row, folding open
                  in place. MATERIAL and SILHOUETTE are hints for the AI's
                  garment reading — "cotton", "oversized". Neither applies to
                  a scent, and the fragrance panel replaces both rows, so
                  they'd only be dead inputs there. VALUE stays, since a
                  bottle has a price like anything else. Same
                  prefilled-and-resubmitted behaviour as COLOR(S) above. */}
              <details className="group/info rounded-xl border border-black/10 transition-colors open:border-black/20 dark:border-white/10 dark:open:border-white/20">
                <summary className="flex cursor-pointer list-none items-center gap-4 rounded-xl p-4 [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-black dark:text-white">ADDITIONAL DETAILS</span>
                    <span className="mt-1 block truncate text-black/40 dark:text-white/40">
                      {(isFragrance(editCategory, editSubcategory)
                        ? [editItemValue]
                        : [editMaterialHint, editSilhouetteHint, editItemValue]
                      )
                        .map((value) => value.trim())
                        .filter(Boolean)
                        .join(" · ")
                        .toUpperCase() ||
                        (isFragrance(editCategory, editSubcategory) ? "VALUE" : "MATERIAL, SILHOUETTE AND VALUE")}
                    </span>
                  </span>
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-4 w-4 shrink-0 text-black/30 transition-transform duration-200 group-open/info:rotate-90 dark:text-white/30"
                    aria-hidden
                  >
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                </summary>
                <div className="flex flex-col gap-4 border-t border-black/10 p-4 dark:border-white/10">
                  {!isFragrance(editCategory, editSubcategory) && (
                    <div className="grid grid-cols-2 gap-3">
                      <label className="flex min-w-0 flex-col gap-1.5">
                        MATERIAL
                        <input
                          value={editMaterialHint}
                          onChange={(e) => setEditMaterialHint(e.target.value)}
                          placeholder="Cotton, denim"
                          className={editField}
                        />
                      </label>
                      <label className="flex min-w-0 flex-col gap-1.5">
                        SILHOUETTE
                        <input
                          value={editSilhouetteHint}
                          onChange={(e) => setEditSilhouetteHint(e.target.value)}
                          placeholder="Oversized, slim"
                          className={editField}
                        />
                      </label>
                    </div>
                  )}

                  <label className="flex flex-col gap-1.5">
                    VALUE
                    <input
                      value={editItemValue}
                      onChange={(e) => setEditItemValue(e.target.value)}
                      placeholder="$67"
                      className={editField}
                    />
                  </label>
                </div>
              </details>
            </div>
          </div>

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={isSavingEdit}
              className="flex-1 rounded-lg bg-black py-2 text-xs tracking-widest text-white disabled:opacity-50 dark:bg-neutral-200 dark:text-black"
            >
              {isSavingEdit ? "SAVING..." : "SAVE"}
            </button>
            <button
              type="button"
              onClick={() => setShowEditForm(false)}
              className="flex-1 rounded-lg border border-black/10 py-2 text-xs tracking-widest dark:border-white/10"
            >
              CANCEL
            </button>
          </div>
        </form>
      </div>

      {/* Delete confirmation, in the closet's DID YOU MEAN dialog's style. */}
      {showDeleteConfirm && item && (
        <div className="animate-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/20 p-4">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-item-title"
            className="flex w-[360px] max-w-full flex-col gap-5 rounded-2xl border border-black/5 bg-white p-6 shadow-lg dark:border-white/10 dark:bg-neutral-900"
          >
            <div className="flex flex-col gap-2">
              <h2 id="delete-item-title" className="text-xs tracking-widest">
                DELETE ITEM
              </h2>
              <p className="text-sm text-black/60 dark:text-white/60">
                This will permanently delete {item.name ?? item.code}. This can&apos;t be undone.
              </p>
            </div>
            <div className="flex gap-3">
              <button
                onClick={handleDelete}
                disabled={isDeleting}
                className="flex-1 rounded-lg bg-black py-2 text-xs tracking-widest text-white disabled:opacity-50 dark:bg-neutral-200 dark:text-black"
              >
                {isDeleting ? "DELETING..." : "DELETE"}
              </button>
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 rounded-lg border border-black/10 py-2 text-xs tracking-widest dark:border-white/10"
              >
                CANCEL
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

export default function ItemDetailPage() {
  return (
    <Suspense fallback={null}>
      <ItemDetailPageContent />
    </Suspense>
  )
}