"use client"

import { Suspense, useEffect, useRef, useState, ViewTransition, type ReactNode } from "react"
import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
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
            className="flex overflow-hidden rounded-md border border-black/10 dark:border-white/10"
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
  // VIEW PIECE ANALYTICS — DATE ADDED, TIMES WORN and ITEM VALUE, opened
  // under the link at the bottom of the details.
  const [showAnalytics, setShowAnalytics] = useState(false)
  // Which photo the card shows (front, then back), and a swipe across it.
  const [photoIndex, setPhotoIndex] = useState(0)
  const photoSwipe = useRef<{ x: number; pointer: number } | null>(null)
  // STYLE WITH → From your wardrobe shows four pieces until VIEW ALL.
  const [showAllPairs, setShowAllPairs] = useState(false)
  const allItems = useDeviceQuery(api.items.getAllItems)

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

  // "Dark black", "Light grey", "Navy": a colour's name in words, with the
  // piece's tone in front of its main colour.
  function colorWords(name: string, shade?: string | null): string {
    const tone = shade === "DARK" ? "dark " : shade === "LIGHT" ? "light " : ""
    const words = `${tone}${name.toLowerCase()}`
    return words.charAt(0).toUpperCase() + words.slice(1)
  }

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
  const shownPairs = showAllPairs ? wardrobePairs : wardrobePairs.slice(0, 4)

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
  // then the edit menu, then the PIECE ANALYTICS bubble, and only falls
  // through to leaving the page entirely if none of those are open.
  // Computed above the `item === null` early return below since hooks
  // can't be called conditionally.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      if (showDeleteConfirm) {
        setShowDeleteConfirm(false)
      } else if (showEditForm) {
        setShowEditForm(false)
      } else if (showAnalytics) {
        setShowAnalytics(false)
      } else {
        router.push(closeHref)
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [showDeleteConfirm, showEditForm, showAnalytics, closeHref, router])

  // PIECE ANALYTICS deliberately has NO click-outside handler, unlike the
  // SORT BY dropdown on the grid page. It's a panel you read alongside the
  // rest of the item — you'll click the photo, scroll the details, open a
  // WHEN TO APPLY row — and closing it on the first stray click made it
  // impossible to keep the stats visible while doing any of that. It closes
  // on its own link, on Escape, or when you leave the page, which unmounts
  // this component and resets the state with it.
  //
  // SORT BY keeps its click-outside because it's a menu: you open it to make
  // one choice, and it should get out of the way the moment you're done.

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
    <main className="flex h-dvh flex-col overflow-hidden bg-white text-black dark:bg-neutral-950 dark:text-white">
      {/* Height is pinned explicitly rather than left to size itself from
          content, because this header's children (icon buttons) are shorter
          than the grid page's, so content-sizing makes the two pages' headers
          different heights — and they have to match, or the header visibly
          jumps during the shared-element transition between the pages.

          The grid header (app/page.tsx) is pinned to this SAME literal, so
          the only way they can drift apart is if someone edits one and not
          the other. */}
      <header className="relative flex h-[72px] shrink-0 items-center justify-between px-8">
        <Link
          href={closeHref}
          aria-label="Close"
          className="z-10 text-xl leading-none text-black/70 hover:text-black dark:text-white/70 dark:hover:text-white"
        >
          ×
        </Link>

        <span className="pointer-events-none absolute inset-x-0 text-center text-[11px] tracking-[0.3em] text-black/50 dark:text-white/50">
          PIECE DETAILS
        </span>

        <div className="z-10 flex items-center gap-6">
          <button
            onClick={openEditForm}
            disabled={!item}
            aria-label="Edit item"
            className="text-black/70 hover:text-black disabled:opacity-30 dark:text-white/70 dark:hover:text-white"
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
            className="text-black/70 hover:text-black disabled:opacity-30 dark:text-white/70 dark:hover:text-white"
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
      </header>

      {/* The photo on the left, everything about the piece on the right; on
          a phone, one above the other. The page scrolls as a whole, and on
          a wide screen the photo stays put while the details scroll past. */}
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-[1160px] items-start gap-8 px-5 pb-16 pt-2 md:grid-cols-2 md:gap-12 md:px-10 md:pt-6 lg:gap-16">
          {/* The photos: front, and back when there is one, one at a time.
              The bars at the bottom switch between them, and so does a swipe
              across the card. */}
          <div className="md:sticky md:top-6">
            <div
              onPointerDown={handlePhotoPointerDown}
              onPointerUp={handlePhotoPointerUp}
              onPointerCancel={() => {
                photoSwipe.current = null
              }}
              className="relative aspect-square w-full touch-pan-y select-none overflow-hidden rounded-2xl border border-black/10 bg-neutral-50 dark:border-white/10 dark:bg-neutral-900"
            >
              {photos.length > 1 && (
                <span className="absolute left-5 top-4 z-10 text-[10px] tracking-[0.2em] text-black/45 dark:text-white/45">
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
                      className={`absolute inset-0 flex items-center justify-center p-[9%] transition-opacity duration-300 ${
                        index === shownPhoto ? "opacity-100" : "pointer-events-none opacity-0"
                      }`}
                    >
                      {/* Footwear gets a horizontal flip when needsFlip was set
                          by the AI analysis, so every shoe reads as pointing
                          right — the same flip as its closet tile. */}
                      <img
                        src={photo.url}
                        alt={`${item?.name ?? item?.code ?? "Item"}${photo.side === "back" ? " (back)" : ""}`}
                        draggable={false}
                        className="h-full w-full object-contain"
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
                <div className="absolute inset-x-0 bottom-4 z-10 flex justify-center gap-1">
                  {photos.map((photo, index) => (
                    <button
                      key={photo.side}
                      type="button"
                      onClick={() => setPhotoIndex(index)}
                      aria-label={`Show the ${photo.side} photo`}
                      aria-pressed={index === shownPhoto}
                      className="flex h-6 items-center px-1"
                    >
                      <span
                        className={`block h-[3px] w-8 rounded-full transition-colors duration-200 ${
                          index === shownPhoto ? "bg-black dark:bg-white" : "bg-black/20 dark:bg-white/25"
                        }`}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-col md:pt-4">
            <p className="text-[11px] uppercase tracking-[0.25em] text-black/45 dark:text-white/45">
              {item ? (
                <>
                  {categoryDisplayName(item.category)}
                  {item.subcategory ? ` / ${item.subcategory}` : ""}
                </>
              ) : (
                "···"
              )}
            </p>
            <h1 className="mt-3 text-[28px] font-medium leading-[1.15] md:text-[32px]">
              {item ? item.name ?? item.code : "···"}
            </h1>

            {/* The brand, when analysis found one or it was set by hand. */}
            {item?.brand && (
              <p className="mt-2.5 text-[11px] uppercase tracking-[0.2em] text-black/55 dark:text-white/55">
                {item.brand}
              </p>
            )}

            {item && isFragrance(item.category, item.subcategory) ? (
              // A fragrance's notes, performance and when to wear it, in
              // place of the garment's chips and colours, none of which
              // describe a scent.
              <div className="mt-7">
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
                    className="mt-6 rounded-md bg-black px-4 py-2.5 text-[10px] tracking-[0.2em] text-white disabled:opacity-50 dark:bg-white dark:text-black"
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
                      DENIM. Until it's analyzed, the button to do that. */}
                  {chips.length > 0 ? (
                    <div className="mt-5 flex flex-wrap gap-2">
                      {chips.map((chip, index) => (
                        <span
                          key={index}
                          className="rounded-md border border-black/15 bg-black/[0.03] px-3.5 py-2 text-[10px] uppercase tracking-[0.18em] text-black/75 dark:border-white/15 dark:bg-white/[0.05] dark:text-white/80"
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
                        className="mt-5 self-start rounded-md bg-black px-4 py-2.5 text-[10px] tracking-[0.2em] text-white disabled:opacity-50 dark:bg-white dark:text-black"
                      >
                        {isAnalyzing ? "ANALYZING..." : "ANALYZE WITH AI"}
                      </button>
                    )
                  )}

                  {displayColors.length > 0 && (
                    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-black/65 dark:text-white/65">
                      {displayColors.map((color, index) => (
                        <span key={index} className="flex items-center gap-2">
                          <span
                            aria-hidden
                            className="h-3.5 w-3.5 rounded-full border border-black/15 dark:border-white/20"
                            style={{
                              backgroundColor: index === 0 ? shadeHex(color.hex, item.colorShade) : color.hex,
                            }}
                          />
                          {colorWords(color.name, index === 0 ? item.colorShade : undefined)}
                        </span>
                      ))}
                    </div>
                  )}

                  <hr className="mt-7 border-black/10 dark:border-white/10" />

                  {/* What to wear it with: the colours that suit it, then the
                      pieces in the closet in those colours, strongest
                      pairing first and one of each kind before any seconds. */}
                  <section aria-labelledby="style-with" className="mt-7">
                    <h2 id="style-with" className="text-[12px] font-medium tracking-[0.25em]">
                      STYLE WITH
                    </h2>
                    <p className="mt-4 text-[12px] text-black/50 dark:text-white/50">Complementary colors</p>
                    {item.complementaryColors && item.complementaryColors.length > 0 ? (
                      <div className="mt-3 flex flex-wrap gap-3">
                        {item.complementaryColors.map((color, index) => (
                          <span
                            key={index}
                            title={color.tier ? `${color.name} · ${color.tier}` : color.name}
                            className="block h-7 w-7 rounded-full border border-black/15 dark:border-white/15"
                            style={{ backgroundColor: color.hex }}
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-[12px] text-black/35 dark:text-white/35">Not analyzed yet.</p>
                    )}

                    {item.complementaryColors && item.complementaryColors.length > 0 && allItems !== undefined && (
                      <>
                        <div className="mt-6 flex items-baseline justify-between">
                          <p className="text-[12px] text-black/50 dark:text-white/50">From your wardrobe</p>
                          {wardrobePairs.length > 4 && (
                            <button
                              type="button"
                              onClick={() => setShowAllPairs((prev) => !prev)}
                              aria-expanded={showAllPairs}
                              className="text-[10px] tracking-[0.2em] text-black/50 transition-colors hover:text-black dark:text-white/50 dark:hover:text-white"
                            >
                              {showAllPairs ? "SHOW LESS" : "VIEW ALL ›"}
                            </button>
                          )}
                        </div>
                        {wardrobePairs.length > 0 ? (
                          <div className="mt-3 grid grid-cols-4 gap-2.5">
                            {shownPairs.map((piece) => (
                              <Link
                                key={piece._id}
                                href={`/item/${piece._id}`}
                                title={piece.name ?? piece.code}
                                className="flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-black/10 bg-neutral-50 p-2 transition-colors hover:border-black/30 dark:border-white/10 dark:bg-neutral-900 dark:hover:border-white/30"
                              >
                                {piece.frontImageUrl ? (
                                  <img
                                    src={piece.frontImageUrl}
                                    alt={piece.name ?? piece.code}
                                    className="h-full w-full object-contain"
                                    style={piece.needsFlip ? { transform: "scaleX(-1)" } : undefined}
                                  />
                                ) : (
                                  <span className="text-[10px] tracking-widest text-black/30 dark:text-white/30">
                                    {piece.code}
                                  </span>
                                )}
                              </Link>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-2 text-[12px] text-black/35 dark:text-white/35">
                            Nothing in your closet in these colors yet.
                          </p>
                        )}
                      </>
                    )}
                  </section>
                </>
              )
            )}

            {item && inBuilder && (
              <Link
                href={`/outfits/new?with=${id}`}
                className="mt-8 flex h-12 w-full items-center justify-center rounded-md bg-black text-[11px] tracking-[0.25em] text-white transition-opacity hover:opacity-90 dark:bg-[#e9e8e3] dark:text-black"
              >
                BUILD OUTFIT WITH THIS PIECE
              </Link>
            )}

            {/* When it was added, how often it's been worn and what it's
                worth, opened under the link rather than over the page. */}
            <div className="mt-5 flex flex-col items-center">
              <button
                type="button"
                onClick={() => setShowAnalytics((prev) => !prev)}
                disabled={!item}
                aria-expanded={showAnalytics}
                aria-controls="piece-analytics"
                className="text-[10px] tracking-[0.2em] text-black/50 transition-colors hover:text-black disabled:opacity-30 dark:text-white/50 dark:hover:text-white"
              >
                VIEW PIECE ANALYTICS ↗
              </button>
              {showAnalytics && item && (
                <div
                  id="piece-analytics"
                  className="animate-fade-in mt-4 flex w-full flex-col gap-2 rounded-lg border border-black/10 px-4 py-2 text-xs tracking-widest dark:border-white/10"
                >
                  <div className="flex justify-between border-b border-hairline py-2">
                    <span className="text-black/40 dark:text-white/40">DATE ADDED</span>
                    <span className="uppercase">{formatDate(item.createdAt)}</span>
                  </div>
                  <div className="flex justify-between border-b border-hairline py-2">
                    <span className="text-black/40 dark:text-white/40">TIMES WORN</span>
                    <span className="uppercase">{item.timesWorn ?? 0}</span>
                  </div>
                  <div className="flex justify-between py-2">
                    <span className="text-black/40 dark:text-white/40">ITEM VALUE</span>
                    <span className="uppercase">{item.itemValue ?? "Not set"}</span>
                  </div>
                  {/* Runs analysis again on an analyzed piece, e.g. after the
                      prompt changes. */}
                  {item.analyzedAt && (
                    <button
                      onClick={handleAnalyze}
                      disabled={isAnalyzing}
                      className="mb-1 self-start text-[10px] text-black/50 transition-colors hover:text-black disabled:opacity-50 dark:text-white/50 dark:hover:text-white"
                    >
                      {isAnalyzing ? "RE-ANALYZING..." : "RE-ANALYZE"}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Edit item overlay — a centered popup/modal (dimmed backdrop,
          click-outside-to-close, fade+scale entrance), same convention as
          the Add Item modal elsewhere in the app. Sized wider than a basic
          form card (max-w-4xl) with a two-column layout inside (fields on
          the left, photos on the right) so there's room to breathe instead
          of everything cramped into one narrow stack. Clicking the dimmed
          backdrop closes it; clicking inside the card does not (the
          stopPropagation on the form). Still always mounted (rather than
          conditionally rendered) so it can fade/scale in and out instead of
          just popping. */}
      <div
        aria-hidden={!showEditForm}
        onClick={() => setShowEditForm(false)}
        className={`fixed inset-0 z-40 flex items-center justify-center bg-black/20 p-6 transition-opacity duration-200 ${
          showEditForm ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <form
          onSubmit={handleSaveEdit}
          onClick={(e) => e.stopPropagation()}
          className={`flex max-h-[90vh] w-full max-w-4xl flex-col gap-10 overflow-y-auto bg-white p-10 text-black shadow-lg transition-all duration-200 ease-out dark:bg-neutral-900 dark:text-white ${
            showEditForm ? "scale-100 opacity-100" : "scale-95 opacity-0"
          }`}
        >
          <h2 className="text-xs tracking-widest">EDIT ITEM</h2>

          <div className="grid grid-cols-1 gap-12 md:grid-cols-2">
            <div className="flex flex-col gap-5">
              <label className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60">
                CATEGORY
                <select
                  value={editCategory}
                  onChange={(e) => {
                    const nextCategory = e.target.value as Category
                    setEditCategory(nextCategory)
                    setEditSubcategory(subcategoryOptions[nextCategory][0])
                  }}
                  className="border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
                >
                  {categories.map((category) => (
                    <option key={category} value={category}>
                      {categoryDisplayName(category)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60">
                TYPE
                <select
                  value={editSubcategory}
                  onChange={(e) => setEditSubcategory(e.target.value)}
                  className="border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
                >
                  {subcategoryOptions[editCategory].map((subcategory) => (
                    <option key={subcategory} value={subcategory}>
                      {subcategory}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60">
                NAME (OPTIONAL)
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Grey Adidas Shirt"
                  className="border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
                />
              </label>

              {/* COLOR(S) and TONE are hidden for fragrances. A perfume's
                  "color" is the bottle's, which says nothing about the scent
                  and isn't what the fragrance panel shows anyway.

                  The VALUES are still submitted unchanged on save: the state
                  stays prefilled from the item, and updateItem patches
                  `colors`/`colorShade` unconditionally, so sending undefined
                  here would clear them — and the grid tile still uses an
                  item's colors to render its silhouette. Hiding the control
                  is not the same as dropping the data. */}
              {!isFragrance(editCategory, editSubcategory) && (
                <>
                <label className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60">
                  COLOR(S)
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setEditColors([])}
                      className={`border px-2 py-1 text-xs tracking-widest transition-colors duration-200 ${
                        editColors.length === 0
                          ? "border-black bg-black text-white dark:border-white dark:bg-white dark:text-black"
                          : "border-black/10 text-black/60 hover:text-black dark:border-white/10 dark:text-white/60 dark:hover:text-white"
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
                          className={`flex items-center gap-1.5 border px-2 py-1 text-xs tracking-widest transition-colors duration-200 ${
                            isSelected
                              ? "border-black bg-black text-white dark:border-white dark:bg-white dark:text-black"
                              : "border-black/10 text-black/60 hover:text-black dark:border-white/10 dark:text-white/60 dark:hover:text-white"
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full border border-black/10 dark:border-white/10"
                            style={{ backgroundColor: color.hex }}
                          />
                          {color.name}
                          {isSelected && <span className="text-[10px] opacity-70">{selectedIndex + 1}</span>}
                        </button>
                      )
                    })}
                  </div>
                </label>

                <label className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60">
                  TONE (PRIMARY)
                  <select
                    value={editColorShade}
                    onChange={(e) => setEditColorShade(e.target.value)}
                    className="border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
                  >
                    <option value="">-</option>
                    <option value="LIGHT">LIGHT</option>
                    <option value="DARK">DARK</option>
                  </select>
                </label>
                </>
              )}

              {/* Manual flip override — only makes sense for footwear, so
                  it's gated on editCategory here rather than always shown.
                  Toggling it immediately mirrors the FRONT preview below
                  (see the style prop on both branches of that image) so you
                  can see the result before saving, same as how the flip
                  actually renders on the grid tile and this page's own
                  display image once saved. Same pill-switch styling as the
                  "SHOW ADD TILE IN GRID" switch in the Add Item modal
                  (app/page.tsx), for visual consistency. */}
              {editCategory === "SHOES" && (
                <label className="flex items-center justify-between text-xs tracking-widest text-black/60 dark:text-white/60">
                  FLIP IMAGE (FACE RIGHT)
                  <button
                    type="button"
                    role="switch"
                    aria-checked={editNeedsFlip}
                    onClick={() => setEditNeedsFlip((prev) => !prev)}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 ${
                      editNeedsFlip ? "bg-black dark:bg-white" : "bg-black/15 dark:bg-white/15"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 dark:bg-neutral-900 ${
                        editNeedsFlip ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </button>
                </label>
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
                <div className="flex flex-col gap-5">
                  {([
                    ["TOP NOTES", editNotesTop, setEditNotesTop, "bergamot, lemon, cardamom"],
                    ["MIDDLE NOTES", editNotesMiddle, setEditNotesMiddle, "sage, juniper, geranium"],
                    ["BASE NOTES", editNotesBase, setEditNotesBase, "amberwood, tonka, vetiver"],
                  ] as const).map(([label, value, setValue, placeholder]) => (
                    <label
                      key={label}
                      className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60"
                    >
                      {label}
                      <input
                        type="text"
                        value={value}
                        onChange={(e) => setValue(e.target.value)}
                        placeholder={placeholder}
                        className="border-b border-black/20 bg-transparent py-1 text-sm tracking-normal text-black placeholder:text-black/25 focus:border-black focus:outline-none dark:border-white/20 dark:text-white dark:placeholder:text-white/25 dark:focus:border-white"
                      />
                    </label>
                  ))}
                  <p className="text-xs tracking-widest text-black/30 dark:text-white/30">
                    COMMA-SEPARATED · LEAVE ALL THREE EMPTY TO CLEAR
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-5">
              <div className="flex gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                <label className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60">
                  PHOTO (FRONT)
                  {editFrontPreviewUrl ? (
                    <img
                      src={editFrontPreviewUrl}
                      alt="Front preview"
                      className="aspect-square w-full border border-black/10 bg-neutral-50 object-contain dark:border-white/10 dark:bg-neutral-800"
                      style={editCategory === "SHOES" && editNeedsFlip ? { transform: "scaleX(-1)" } : undefined}
                    />
                  ) : item?.frontImageUrl ? (
                    <img
                      src={item.frontImageUrl}
                      alt="Current front photo"
                      className="aspect-square w-full border border-black/10 bg-neutral-50 object-contain dark:border-white/10 dark:bg-neutral-800"
                      style={editCategory === "SHOES" && editNeedsFlip ? { transform: "scaleX(-1)" } : undefined}
                    />
                  ) : (
                    <div className="aspect-square w-full border border-dashed border-black/10 bg-neutral-50 dark:border-white/10 dark:bg-neutral-800" />
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setEditFrontImageFile(e.target.files?.[0] ?? null)}
                    className="w-full text-xs"
                  />
                </label>
                {!editFrontImageFile && item?.frontImageUrl && (
                  <PhotoVersionControls
                    version={item.frontPhotoVersion}
                    busy={photoBusy.front}
                    error={photoError.front}
                    onEnhance={() => handleEnhanceSaved("front")}
                    onShow={(version) => handleShowVersion("front", version)}
                  />
                )}
                </div>

                <div className="flex min-w-0 flex-1 flex-col gap-2">
                <label className="flex flex-col gap-1 text-xs tracking-widest text-black/60 dark:text-white/60">
                  PHOTO (BACK, OPTIONAL)
                  {editBackPreviewUrl ? (
                    <img
                      src={editBackPreviewUrl}
                      alt="Back preview"
                      className="aspect-square w-full border border-black/10 bg-neutral-50 object-contain dark:border-white/10 dark:bg-neutral-800"
                    />
                  ) : item?.backImageUrl ? (
                    <img
                      src={item.backImageUrl}
                      alt="Current back photo"
                      className="aspect-square w-full border border-black/10 bg-neutral-50 object-contain dark:border-white/10 dark:bg-neutral-800"
                    />
                  ) : (
                    <div className="aspect-square w-full border border-dashed border-black/10 bg-neutral-50 dark:border-white/10 dark:bg-neutral-800" />
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setEditBackImageFile(e.target.files?.[0] ?? null)}
                    className="w-full text-xs"
                  />
                </label>
                {!editBackImageFile && item?.backImageUrl && (
                  <PhotoVersionControls
                    version={item.backPhotoVersion}
                    busy={photoBusy.back}
                    error={photoError.back}
                    onEnhance={() => handleEnhanceSaved("back")}
                    onShow={(version) => handleShowVersion("back", version)}
                  />
                )}
                </div>
              </div>

              {/* Only when there's a new photo for it to apply to. Same pill
                  switch as FLIP IMAGE above. */}
              {(editFrontImageFile || editBackImageFile) && (
                <label className="flex items-center justify-between text-xs tracking-widest text-black/60 dark:text-white/60">
                  ENHANCE NEW PHOTOS
                  <button
                    type="button"
                    role="switch"
                    aria-checked={editEnhance}
                    onClick={() => setEditEnhance((prev) => !prev)}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 ${
                      editEnhance ? "bg-black dark:bg-white" : "bg-black/15 dark:bg-white/15"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 dark:bg-neutral-900 ${
                        editEnhance ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </button>
                </label>
              )}

              <details className="group/info text-xs tracking-widest text-black/60 dark:text-white/60">
                <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-2.5 w-2.5 shrink-0 transition-transform duration-200 group-open/info:rotate-90"
                  >
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                  ADDITIONAL INFO
                </summary>
                <div className="mt-3 flex flex-col gap-4">
                  {/* MATERIAL and SILHOUETTE are hints for the AI's garment
                      reading — "cotton", "oversized". Neither applies to a
                      scent, and the fragrance panel replaces both rows, so
                      they'd only be dead inputs here. ITEM VALUE below stays,
                      since a bottle has a price like anything else. Same
                      prefilled-and-resubmitted behaviour as COLOR(S) above. */}
                  {!isFragrance(editCategory, editSubcategory) && (
                    <>
                    <label className="flex flex-col gap-1">
                      MATERIAL (OPTIONAL)
                      <input
                        value={editMaterialHint}
                        onChange={(e) => setEditMaterialHint(e.target.value)}
                        placeholder="e.g. cotton, denim, leather"
                        className="border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
                      />
                    </label>

                    <label className="flex flex-col gap-1">
                      SILHOUETTE (OPTIONAL)
                      <input
                        value={editSilhouetteHint}
                        onChange={(e) => setEditSilhouetteHint(e.target.value)}
                        placeholder="e.g. oversized, slim, wide-leg"
                        className="border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
                      />
                    </label>
                    </>
                  )}

                  <label className="flex flex-col gap-1">
                    ITEM VALUE (OPTIONAL)
                    <input
                      value={editItemValue}
                      onChange={(e) => setEditItemValue(e.target.value)}
                      placeholder="$67"
                      className="border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
                    />
                  </label>
                </div>
              </details>
            </div>
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowEditForm(false)}
              className="border border-black/10 px-8 py-2 text-xs tracking-widest dark:border-white/10"
            >
              CANCEL
            </button>
            <button
              type="submit"
              disabled={isSavingEdit}
              className="bg-black px-8 py-2 text-xs tracking-widest text-white disabled:opacity-50 dark:bg-neutral-200 dark:text-black"
            >
              {isSavingEdit ? "SAVING..." : "SAVE"}
            </button>
          </div>
        </form>
      </div>

      {/* Delete confirmation */}
      {showDeleteConfirm && item && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20">
          <div className="flex w-80 flex-col gap-4 bg-white p-8 shadow-lg dark:bg-neutral-900">
            <h2 className="text-xs tracking-widest">DELETE ITEM</h2>
            <p className="text-sm text-black/60 dark:text-white/60">
              This will permanently delete {item.name ?? item.code}. This can&apos;t be
              undone.
            </p>
            <div className="flex gap-2">
              <button
                onClick={handleDelete}
                disabled={isDeleting}
                className="flex-1 bg-black py-2 text-xs tracking-widest text-white disabled:opacity-50 dark:bg-neutral-200 dark:text-black"
              >
                {isDeleting ? "DELETING..." : "DELETE"}
              </button>
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 border border-black/10 py-2 text-xs tracking-widest dark:border-white/10"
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