"use client"

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { useAi, useDeviceAction, useDeviceMutation, useDeviceQuery } from "@/contexts/device"
import type { FunctionReturnType } from "convex/server"
import { api } from "@/convex/_generated/api"
import type { Doc, Id } from "@/convex/_generated/dataModel"
import { MenuPanel } from "@/components/MenuPanel"
import { HeaderActionButton, PlusIcon } from "@/components/HeaderActionButton"

// A chart row exactly as listCharts returns it: the stored document, the
// resolved image URL, and the fit verdict computed on read. Derived from the
// function rather than written out by hand, so adding a field to the query
// can't leave this stale.
type ChartRow = FunctionReturnType<typeof api.sizing.listCharts>[number]

// The laptop breakpoint, read as an external store rather than mirrored into
// state. Same 1024px as Tailwind's `lg:` and as .stats-dock in globals.css —
// the one number that decides whether the stats form is a column or a sheet.
const DESKTOP_QUERY = "(min-width: 1024px)"

function subscribeDesktop(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

function getIsDesktop() {
  return window.matchMedia(DESKTOP_QUERY).matches
}

// Mirrors convex/fitMath.ts. Duplicated rather than imported because that
// module is server code and this list is display order plus display labels —
// two different concerns that happen to share a vocabulary.
const GARMENT_OPTIONS: { value: string; label: string }[] = [
  { value: "T_SHIRT", label: "T-SHIRT" },
  { value: "SHIRT", label: "SHIRT" },
  { value: "SWEATER", label: "SWEATER" },
  { value: "HOODIE", label: "HOODIE" },
  { value: "JACKET", label: "JACKET" },
  { value: "COAT", label: "COAT" },
  { value: "PANTS", label: "PANTS" },
  { value: "SHORTS", label: "SHORTS" },
  { value: "SKIRT", label: "SKIRT" },
  { value: "DRESS", label: "DRESS" },
]

const FIT_OPTIONS: { value: string; label: string }[] = [
  { value: "SNUG", label: "SNUG" },
  { value: "TRUE_TO_SIZE", label: "TRUE TO SIZE" },
  { value: "RELAXED", label: "RELAXED" },
]

type TapeKey =
  "chestCm" | "waistCm" | "hipCm" | "inseamCm" | "shoulderCm" | "sleeveCm"

// The optional tape measurements, in the order you would work down your own
// body. `hint` says what to measure, because "shoulder" on its own invites six
// different numbers.
const TAPE_FIELDS: { key: TapeKey; label: string; hint: string }[] = [
  { key: "chestCm", label: "CHEST", hint: "around the fullest part" },
  { key: "waistCm", label: "WAIST", hint: "at the natural waist" },
  { key: "hipCm", label: "HIP", hint: "around the seat" },
  { key: "inseamCm", label: "INSEAM", hint: "crotch to ankle" },
  {
    key: "shoulderCm",
    label: "SHOULDER",
    hint: "seam to seam across the back",
  },
  { key: "sleeveCm", label: "SLEEVE", hint: "shoulder to wrist" },
]

const IN_TO_CM = 2.54
const LB_TO_KG = 0.45359237

// Everything is stored in metric (see convex/schema.ts) so that flipping the
// unit toggle can never alter a saved figure. These convert for display only.
function cmToInches(cm: number): number {
  return cm / IN_TO_CM
}

function splitFeetInches(cm: number): { feet: number; inches: number } {
  const total = Math.round(cmToInches(cm))
  return { feet: Math.floor(total / 12), inches: total % 12 }
}

// Trailing zeroes read as false precision on a figure someone typed by hand,
// so 97.0 shows as 97 and 97.5 stays 97.5.
function trim(value: number): string {
  return String(Math.round(value * 10) / 10)
}

function formatLength(cm: number | undefined, imperial: boolean): string {
  if (cm === undefined || cm === null) return "—"
  return imperial ? `${trim(cmToInches(cm))}"` : `${trim(cm)}cm`
}

// Canonical measurement names are written for code; these are for people.
// Only the ones that don't read correctly as-is appear here.
const MEASUREMENT_LABELS: Record<string, string> = {
  SLEEVE_CB: "SLEEVE (CTR BACK)",
}

function measurementLabel(name: string): string {
  return MEASUREMENT_LABELS[name] ?? name
}

// The saved profile as one line, for the phone's collapsed stats card.
// Height reads as feet and inches rather than a decimal because that's how
// anyone says it out loud.
function describeProfile(profile: Doc<"bodyProfile"> | null, imperial: boolean): string {
  if (!profile) return "Not set yet"
  const parts: string[] = []

  if (typeof profile.heightCm === "number") {
    if (imperial) {
      const { feet, inches } = splitFeetInches(profile.heightCm)
      parts.push(`${feet}'${inches}"`)
    } else {
      parts.push(`${trim(profile.heightCm)}cm`)
    }
  }
  if (typeof profile.weightKg === "number") {
    parts.push(
      imperial ? `${Math.round(profile.weightKg / LB_TO_KG)} lb` : `${trim(profile.weightKg)} kg`
    )
  }
  if (profile.sex) parts.push(profile.sex === "FEMALE" ? "Women's" : "Men's")
  if (profile.fitPreference) {
    const label = FIT_OPTIONS.find((option) => option.value === profile.fitPreference)?.label
    // Title case: the buttons shout in caps, a sentence shouldn't.
    if (label) parts.push(label.charAt(0) + label.slice(1).toLowerCase())
  }

  return parts.length > 0 ? parts.join(" · ") : "Not set yet"
}

function garmentLabelFor(value: string): string {
  return (
    GARMENT_OPTIONS.find((option) => option.value === value)?.label ?? value
  )
}

function TagIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      className="h-3.5 w-3.5"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L2 12V2h10l8.6 8.6a2 2 0 010 2.8z"
      />
      <circle cx="7" cy="7" r="1.1" />
    </svg>
  )
}

/** Points down when closed, up when open. */
function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      className={`h-3.5 w-3.5 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
    </svg>
  )
}

const INPUT_CLASS =
  "rounded-md border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"
const FIELD_CLASS =
  "flex flex-col gap-1 text-[10px] tracking-widest text-black/60 dark:text-white/60"

// ---------------------------------------------------------------------------

export default function SizingPage() {
  const profile = useDeviceQuery(api.sizing.getBodyProfile)
  const generateUploadUrl = useDeviceMutation(api.items.generateUploadUrl)
  const createChart = useDeviceMutation(api.sizing.createChart)
  const updateChart = useDeviceMutation(api.sizing.updateChart)
  const saveChart = useDeviceMutation(api.sizing.saveChart)
  const deleteChart = useDeviceMutation(api.sizing.deleteChart)
  // sizingRead, not sizing: the reader runs on Convex's Node runtime and so
  // lives in its own file (see convex/sizingRead.ts).
  const readChart = useDeviceAction(api.sizingRead.readChart)
  // Charts are read by AI, so adding one is only offered where AI is on
  // (convex/ai.ts). Measurements, and charts already read, work everywhere.
  const ai = useAi()

  // Which units to display in. The saved preference is the default, and this
  // override is set only when the toggle is actually clicked — so the page
  // never has to copy the query's value into state with an effect, and the
  // toggle still takes effect on the chart cards immediately.
  const [unitsOverride, setUnitsOverride] = useState<
    "IMPERIAL" | "METRIC" | null
  >(null)
  const imperial = (unitsOverride ?? profile?.units ?? "IMPERIAL") !== "METRIC"

  // Declared after `imperial` because the verdict text is worded in whichever
  // unit is on screen, and the query re-runs when that changes.
  const charts = useDeviceQuery(api.sizing.listCharts, { unitsImperial: imperial })

  const [showAdd, setShowAdd] = useState(false)
  const [newGarmentType, setNewGarmentType] = useState("HOODIE")
  const [newLabel, setNewLabel] = useState("")
  const [newBrand, setNewBrand] = useState("")
  const [newFile, setNewFile] = useState<File | null>(null)
  const [newPreview, setNewPreview] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // The live object URL, held in a ref as well as in state. A state updater
  // can run twice (StrictMode in development), so creating or revoking a blob
  // URL inside one would leak a URL on every pick; the ref is what makes
  // revoke-then-create a single, ordinary side effect.
  const previewUrlRef = useRef<string | null>(null)

  // Charts this browser has a read in flight for. Kept here rather than on the
  // document because it describes this client's pending request, not the
  // chart's own state — a second tab shouldn't show "READING…" for a call it
  // didn't make.
  const [reading, setReading] = useState<Record<string, boolean>>({})

  // A failure that never reached the server at all — the action records its
  // own errors on the chart row, so this only covers not being able to call it.
  const [callErrors, setCallErrors] = useState<Record<string, string>>({})
  // Which chart the right-hand pane is showing. Nullable and resolved against
  // the live list below rather than corrected in an effect, so deleting the
  // chart you were looking at simply falls through to the newest one instead
  // of leaving a dangling id or triggering a re-render to fix it.
  const [selectedId, setSelectedId] = useState<Id<"sizeCharts"> | null>(null)
  const [showChartList, setShowChartList] = useState(false)
  // Phone only: the stats form lives in a dialog there rather than a column.
  // It is the SAME form either way — one React instance that CSS repositions
  // (.stats-dock in globals.css) — so this flag changes where the panel sits,
  // never whether it exists.
  const [showStats, setShowStats] = useState(false)
  // Mirrors the panel's own draft state up here, so the phone's summary card
  // can say the figures behind it aren't the saved ones yet.
  const [statsDirty, setStatsDirty] = useState(false)
  const statsTriggerRef = useRef<HTMLButtonElement>(null)
  const statsDockRef = useRef<HTMLDivElement>(null)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Id<"sizeCharts"> | null>(
    null,
  )

  // charts is ordered newest first, so the fallback shows the most recent.
  // Deliberately the most recent of ALL charts, not just the saved ones: a
  // draft you haven't saved yet is still the thing you were working on, and
  // defaulting past it would leave it on screen nowhere and unreachable
  // after a reload.
  const selectedChart =
    (charts ?? []).find((chart) => chart._id === selectedId) ??
    (charts ?? [])[0]

  // The switcher lists saved charts only — a draft isn't part of your
  // collection until you say it is.
  const savedCharts = (charts ?? []).filter((chart) => chart.saved)

  // The phone's collapsed stats card. Lives inside the chart pane, between
  // the chart's name and the recommendation it drives — so it's handed to
  // ChartDetail rather than rendered here, and only falls back to the left
  // column when there is no chart to put it in.
  const statsSummary =
    profile === undefined ? null : (
      <button
        ref={statsTriggerRef}
        onClick={() => setShowStats(true)}
        aria-expanded={showStats}
        className="flex w-full flex-col gap-2 rounded-lg border border-black/20 p-4 text-left transition-colors duration-200 hover:border-black/40 dark:border-white/20 dark:hover:border-white/40"
      >
        <span className="flex items-center justify-between">
          <span className="text-xs tracking-widest">YOUR STATS</span>
          {/* Full strength rather than the 40% of the labels around it: this
              is the card's one action, and on a phone it's the only way into
              the form. */}
          <span className="flex items-center gap-1 text-[10px] tracking-[0.15em]">
            {/* The card shows the saved figures. If the form behind it has
                edits that haven't landed, say so here rather than let the
                summary read as the current truth. */}
            {statsDirty ? "UNSAVED" : "EDIT"}
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              className="h-3.5 w-3.5"
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 6l6 6-6 6" />
            </svg>
          </span>
        </span>
        <span className="text-sm text-black/60 dark:text-white/60">
          {describeProfile(profile, imperial)}
        </span>
      </button>
    )

  const setPreviewFrom = useCallback((file: File | null) => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
    if (!file) {
      setNewPreview(null)
      return
    }
    const url = URL.createObjectURL(file)
    previewUrlRef.current = url
    setNewPreview(url)
  }, [])

  const acceptFile = useCallback(
    (file: File | null | undefined) => {
      if (!file || !file.type.startsWith("image/")) return
      setNewFile(file)
      setPreviewFrom(file)
    },
    [setPreviewFrom],
  )

  const closeAdd = useCallback(() => {
    setShowAdd(false)
    setNewFile(null)
    setPreviewFrom(null)
    setNewLabel("")
    setNewBrand("")
    setIsDragging(false)
  }, [setPreviewFrom])

  // Focus goes back to the card that opened the sheet rather than to the top
  // of the document, so closing it doesn't drop a keyboard or screen-reader
  // user at the header with the whole page to walk again.
  const closeStats = useCallback(() => {
    setShowStats(false)
    statsTriggerRef.current?.focus()
  }, [])

  // Whether the sheet is OPEN is derived, not stored. showStats is the
  // request; above 1024px the form is already on screen in its own column, so
  // there is nothing to open. Reading the breakpoint instead of reacting to it
  // means a window dragged across the line can't leave dialog semantics on the
  // sidebar and can't leave two pieces of state disagreeing — and it can't
  // lose a draft either, because the sheet and the column are one element that
  // never unmounts.
  const isDesktop = useSyncExternalStore(
    subscribeDesktop,
    getIsDesktop,
    // The server can't know, and doesn't need to: showStats starts false, so
    // the sheet is shut on the first paint whichever way this answers.
    () => false,
  )
  const sheetOpen = showStats && !isDesktop

  // Focus moves into the sheet so the next Tab reaches the height field rather
  // than the page sitting behind the scrim.
  useEffect(() => {
    if (!sheetOpen) return
    statsDockRef.current?.focus()
  }, [sheetOpen])

  // Navigating away with the dialog open would otherwise leave the last blob
  // URL alive for the lifetime of the tab.
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [])

  // A size chart is almost always something you just screenshotted, so paste is
  // the primary way in and the file picker is the fallback. Bound only while
  // the dialog is open, so Cmd-V elsewhere on the page stays inert.
  useEffect(() => {
    if (!showAdd) return
    function onPaste(event: ClipboardEvent) {
      const items = event.clipboardData?.items
      if (!items) return
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          acceptFile(item.getAsFile())
          event.preventDefault()
          return
        }
      }
    }
    window.addEventListener("paste", onPaste)
    return () => window.removeEventListener("paste", onPaste)
  }, [showAdd, acceptFile])

  useEffect(() => {
    if (!showAdd && !lightbox && !confirmDelete && !showChartList && !sheetOpen)
      return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      // Innermost layer first, so one press never closes two things.
      if (confirmDelete) setConfirmDelete(null)
      else if (lightbox) setLightbox(null)
      else if (showAdd) closeAdd()
      else if (showChartList) setShowChartList(false)
      else if (sheetOpen) closeStats()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [
    showAdd,
    lightbox,
    confirmDelete,
    showChartList,
    sheetOpen,
    closeAdd,
    closeStats,
  ])

  const runRead = useCallback(
    async (id: Id<"sizeCharts">) => {
      setReading((prev) => ({ ...prev, [id]: true }))
      setCallErrors((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      try {
        await readChart({ id })
      } catch (error) {
        console.error("Chart read failed:", error)
        const message = error instanceof Error ? error.message : String(error)
        setCallErrors((prev) => ({ ...prev, [id]: message }))
      } finally {
        setReading((prev) => {
          const next = { ...prev }
          delete next[id]
          return next
        })
      }
    },
    [readChart],
  )

  async function handleAddChart(event: React.FormEvent) {
    event.preventDefault()
    if (!newFile) return
    setIsUploading(true)
    try {
      const uploadUrl = await generateUploadUrl()
      const result = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": newFile.type },
        body: newFile,
      })
      const { storageId } = await result.json()
      const id = await createChart({
        garmentType: newGarmentType,
        imageId: storageId,
        label: newLabel.trim() || undefined,
        brand: newBrand.trim() || undefined,
      })
      closeAdd()
      // Jump to whatever was just added, rather than leaving the pane on the
      // chart you were looking at before.
      setSelectedId(id)
      // Reading the chart takes a few seconds, so the pane appears first and
      // fills in — the same choice as the closet's add-item flow, which
      // doesn't make you wait on analysis either.
      void runRead(id)
    } finally {
      setIsUploading(false)
    }
  }

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-white text-black dark:bg-neutral-950 dark:text-white">
      {/* Same pinned 72px as the closet and item pages, so the menu button
          doesn't shift when you navigate between them. The title is absolutely
          positioned because the two side groups have different widths and a
          flex-centred title would sit off-centre. */}
      <header className="relative flex h-[72px] items-center justify-between border-b border-black/10 px-5 dark:border-white/10 sm:px-8">
        <MenuPanel />
        <h1 className="pointer-events-none absolute inset-x-0 text-center text-xs tracking-widest">
          SIZING HELP
        </h1>
        {ai.on && (
          <HeaderActionButton label="ADD CHART" onClick={() => setShowAdd(true)}>
            <PlusIcon />
          </HeaderActionButton>
        )}
      </header>

      {/* min-h-0 is what lets the two panes scroll independently: without it a
          flex child refuses to shrink below its content, the whole row grows
          past the viewport, and the inner overflow-y-auto never engages. */}
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pt-5 pb-14 sm:px-8 lg:flex-row lg:gap-10 lg:pt-8 lg:overflow-hidden">
        {/* The stats form takes a 320px column it can have on a laptop and
            can't on a phone, where it would push the recommendation — the
            thing you opened the page for — below the fold. So a phone gets a
            one-line summary that opens the same form in a dialog. */}
        {/* max-lg:contents: below the laptop layout this section holds
            nothing visible once a chart is open — the summary card moves into
            the chart pane, and the form is either display:none or a fixed
            sheet — but as a flex item it still took a 24px gap, which pushed
            everything on a phone down for no reason. Dissolving it hands its
            children to the column directly: hidden ones take no gap, and the
            summary card, when it shows, is spaced exactly as before. */}
        <section className="no-scrollbar w-full shrink-0 max-lg:contents lg:w-80 lg:overflow-y-auto">
          {profile === undefined ? (
            <div className="rounded-lg border border-black/10 p-5 dark:border-white/10">
              <h2 className="text-xs tracking-widest">YOUR STATS</h2>
            </div>
          ) : (
            <>
              {/* Only when there's no chart pane to carry it. */}
              {!selectedChart && <div className="lg:hidden">{statsSummary}</div>}

              {/* The only copy of the form. It stays here in the tree and
                  becomes the phone's sheet in CSS, which is what lets it be
                  shared state rather than two forms that drift: there is no
                  second instance to hold stale figures, nothing remounts on a
                  save, and a window crossing the breakpoint can't discard a
                  draft. The key that used to force a re-init went with it. */}
              <div
                ref={statsDockRef}
                tabIndex={-1}
                className={`stats-dock${sheetOpen ? " stats-dock-open" : ""}`}
                role={sheetOpen ? "dialog" : undefined}
                aria-modal={sheetOpen ? true : undefined}
                aria-label={sheetOpen ? "YOUR STATS" : undefined}
              >
                <StatsPanel
                  initialProfile={profile}
                  imperial={imperial}
                  onUnitsChange={setUnitsOverride}
                  onSaved={closeStats}
                  onDirtyChange={setStatsDirty}
                />
              </div>
            </>
          )}
        </section>

        {/* One chart at a time, filling the column. Stacked cards meant the
            chart you cared about was wherever you had last scrolled to, and
            every one of them was cramped into a third of the width it needed.
            The switcher under the add button is how you move between them. */}
        <section className="flex min-w-0 flex-1 flex-col">
          {charts === undefined && (
            <p className="text-sm text-black/40 dark:text-white/40">Loading…</p>
          )}

          {charts !== undefined && charts.length === 0 && ai.ready && !ai.on && (
            <div className="animate-fade-in flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-black/15 px-8 py-20 text-center dark:border-white/15">
              <span className="text-xs tracking-widest">SIZE CHARTS NEED AI</span>
              <span className="max-w-sm text-[11px] leading-relaxed text-black/40 dark:text-white/40">
                Charts are read by AI, which isn&apos;t on for this device. Your
                measurements still save here.
              </span>
            </div>
          )}

          {charts !== undefined && charts.length === 0 && ai.on && (
            <button
              onClick={() => setShowAdd(true)}
              className="animate-fade-in flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-black/15 px-8 py-20 text-center transition-colors duration-200 hover:border-black/30 dark:border-white/15 dark:hover:border-white/30"
            >
              <span className="text-xs tracking-widest">ADD A SIZE CHART</span>
              <span className="max-w-sm text-[11px] leading-relaxed text-black/40 dark:text-white/40">
                Screenshot the size table from a product page and paste it in.
                It gets read into numbers, then compared against your stats to
                work out which size to buy.
              </span>
            </button>
          )}

          {selectedChart && (
            <ChartDetail
              key={selectedChart._id}
              chart={selectedChart}
              imperial={imperial}
              isReading={!!reading[selectedChart._id]}
              callError={callErrors[selectedChart._id]}
              onSave={() => saveChart({ id: selectedChart._id })}
              onDelete={() => setConfirmDelete(selectedChart._id)}
              onOpenImage={() =>
                selectedChart.imageUrl && setLightbox(selectedChart.imageUrl)
              }
              onGarmentType={(value) =>
                updateChart({ id: selectedChart._id, garmentType: value })
              }
              onBasis={(value) =>
                updateChart({ id: selectedChart._id, measurementBasis: value })
              }
              statsSummary={statsSummary}
              switcher={
                // Worth showing only when it would offer something other than
                // what's already on screen: one saved chart that you're
                // already looking at is a menu with nothing in it.
                savedCharts.some((chart) => chart._id !== selectedChart._id) ? (
                  <ChartSwitcher
                    charts={savedCharts}
                    selectedId={selectedChart._id}
                    open={showChartList}
                    onToggle={() => setShowChartList((prev) => !prev)}
                    onSelect={(id) => {
                      setSelectedId(id)
                      setShowChartList(false)
                    }}
                  />
                ) : undefined
              }
            />
          )}
        </section>
      </div>

      {/* ---------------- add chart dialog ----------------
          Clicking the backdrop closes it; the stopPropagation on the form is
          what keeps a click inside the dialog from bubbling out to that
          handler and dismissing the thing you're typing into. Same pair as
          the closet's ADD ITEM modal. */}
      {showAdd && (
        <div
          onClick={closeAdd}
          className="animate-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/20 px-4"
        >
          <form
            onSubmit={handleAddChart}
            onClick={(event) => event.stopPropagation()}
            className="animate-pop-in flex w-full max-w-md flex-col gap-4 rounded-lg bg-white p-6 shadow-lg dark:bg-neutral-900"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-xs tracking-widest">ADD SIZE CHART</h2>
              <button
                type="button"
                onClick={closeAdd}
                aria-label="Close"
                className="text-2xl leading-none text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
              >
                ×
              </button>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault()
                setIsDragging(true)
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setIsDragging(false)
                acceptFile(e.dataTransfer.files?.[0])
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-8 text-center transition-colors duration-200 ${
                isDragging
                  ? "border-black/40 dark:border-white/40"
                  : "border-black/15 hover:border-black/30 dark:border-white/15 dark:hover:border-white/30"
              }`}
            >
              {newPreview ? (
                <>
                  <img
                    src={newPreview}
                    alt="Size chart preview"
                    className="max-h-40 w-auto rounded"
                  />
                  <span className="text-[10px] tracking-widest text-black/40 dark:text-white/40">
                    CLICK TO REPLACE
                  </span>
                </>
              ) : (
                <>
                  <span className="text-[11px] tracking-widest">
                    PASTE, DROP OR CLICK
                  </span>
                  <span className="text-[10px] text-black/40 dark:text-white/40">
                    a screenshot or photo of the size table
                  </span>
                </>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => acceptFile(e.target.files?.[0])}
              />
            </div>

            <label className={FIELD_CLASS}>
              GARMENT
              <select
                value={newGarmentType}
                onChange={(e) => setNewGarmentType(e.target.value)}
                className={INPUT_CLASS}
              >
                {GARMENT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="tracking-normal text-black/40 dark:text-white/40">
                Decides how much room the piece is expected to have — a hoodie
                is cut far wider than a shirt at the same chest.
              </span>
            </label>

            <div className="flex gap-2">
              <label className={`flex-1 ${FIELD_CLASS}`}>
                BRAND (OPTIONAL)
                <input
                  value={newBrand}
                  onChange={(e) => setNewBrand(e.target.value)}
                  placeholder="uniqlo"
                  className={INPUT_CLASS}
                />
              </label>
              <label className={`flex-1 ${FIELD_CLASS}`}>
                NAME (OPTIONAL)
                <input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="sweat full-zip"
                  className={INPUT_CLASS}
                />
              </label>
            </div>

            <div className="flex gap-2">
              <button
                type="submit"
                disabled={!newFile || isUploading}
                className="flex-1 rounded-md bg-black py-2 text-[10px] tracking-widest text-white disabled:opacity-40 dark:bg-neutral-200 dark:text-black"
              >
                {isUploading ? "UPLOADING..." : "ADD CHART"}
              </button>
              <button
                type="button"
                onClick={closeAdd}
                className="flex-1 rounded-md border border-black/10 py-2 text-[10px] tracking-widest dark:border-white/10"
              >
                CANCEL
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ---------------- stats, on a phone ---------------- */}
      {/* Only the scrim is here. The form itself never leaves its place in the
          tree above — it becomes the sheet in CSS — so opening this doesn't
          rebuild it, and tapping outside can't take an unsaved draft with it.
          Below the sheet's z-50, above the page. */}
      {sheetOpen && (
        <div
          onClick={closeStats}
          className="animate-fade-in fixed inset-0 z-40 bg-black/30 lg:hidden"
        />
      )}

      {/* ---------------- delete confirmation ---------------- */}
      {confirmDelete && (
        <div
          onClick={() => setConfirmDelete(null)}
          className="animate-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/20 px-4"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="animate-pop-in flex w-full max-w-xs flex-col gap-4 rounded-lg bg-white p-6 shadow-lg dark:bg-neutral-900"
          >
            <h2 className="text-xs tracking-widest">DELETE CHART</h2>
            <p className="text-[11px] leading-relaxed text-black/60 dark:text-white/60">
              This removes the chart and its image. It can&apos;t be undone.
            </p>
            <div className="flex gap-2">
              <button
                onClick={async () => {
                  const id = confirmDelete
                  setConfirmDelete(null)
                  await deleteChart({ id })
                }}
                className="flex-1 rounded-md bg-black py-2 text-[10px] tracking-widest text-white dark:bg-neutral-200 dark:text-black"
              >
                DELETE
              </button>
              <button
                onClick={() => setConfirmDelete(null)}
                className="flex-1 rounded-md border border-black/10 py-2 text-[10px] tracking-widest dark:border-white/10"
              >
                CANCEL
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- full-size chart image ---------------- */}
      {lightbox && (
        <button
          onClick={() => setLightbox(null)}
          aria-label="Close image"
          className="animate-fade-in fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/70 p-8"
        >
          <img
            src={lightbox}
            alt="Size chart"
            className="max-h-full max-w-full rounded"
          />
        </button>
      )}
    </main>
  )
}

// ---------------------------------------------------------------------------
// Your stats
// ---------------------------------------------------------------------------

// A number the person types. `text` is exactly what they typed and never gets
// rewritten under them; `value` is the same figure in the canonical unit this
// app stores (centimetres for lengths, kilograms for weight) and is written
// only when they type.
//
// That split is what makes the unit toggle safe. The previous version
// converted the TEXT on every switch — type 38, flip to metric and back, and
// you got 38 again only because the rounding happened to cancel. Deriving the
// text from `value` instead means a switch is a fresh render of one stored
// number, so flipping units any number of times can't drift, and saving reads
// `value` directly rather than converting a string one more time.
type NumericField = { text: string; value: number | null }

function lengthField(cm: number | null | undefined, imperial: boolean): NumericField {
  const value = typeof cm === "number" ? cm : null
  return { text: value === null ? "" : trim(imperial ? value / IN_TO_CM : value), value }
}

function weightField(kg: number | null | undefined, imperial: boolean): NumericField {
  const value = typeof kg === "number" ? kg : null
  return { text: value === null ? "" : trim(imperial ? value / LB_TO_KG : value), value }
}

function parseLength(text: string, imperial: boolean): number | null {
  const n = Number(text)
  if (!text.trim() || !Number.isFinite(n)) return null
  return imperial ? n * IN_TO_CM : n
}

function parseWeight(text: string, imperial: boolean): number | null {
  const n = Number(text)
  if (!text.trim() || !Number.isFinite(n)) return null
  return imperial ? n * LB_TO_KG : n
}

/** One decimal place, which is the precision every LENGTH is stored at. A
 *  tenth of a centimetre is a fortieth of an inch, so a figure typed in
 *  inches survives the trip to centimetres and back to the tenth of an inch
 *  the form displays. */
function round1(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10) / 10
}

/** Two decimal places, for WEIGHT, and the extra place is not decoration. A
 *  tenth of a kilogram is 0.22lb — coarser than the 0.1lb the form shows — so
 *  storing weight at one decimal place cannot reproduce the figure that was
 *  typed: 100lb came back as 100.1, 90lb as 89.9, and about half of every
 *  whole number of pounds moved on its way to the database and back. A
 *  hundredth of a kilogram is 0.022lb, which is inside the tenth of a pound
 *  on screen, so the number you entered is the number you see again.
 *
 *  Lengths don't need this and keep round1: a tenth of a centimetre is finer
 *  than the tenth of an inch displayed, so the same problem never arises. */
function round2(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100
}

// The stats form. There is exactly ONE of these in the tree: on a laptop it is
// the sidebar, on a phone the same element becomes a bottom sheet (see the
// wrapper in SizingPage). That is deliberate and it is what makes the whole
// draft problem go away — a single instance cannot hold stale values, cannot
// disagree with a second copy, and cannot lose what you typed when the window
// is resized, because it never unmounts.
//
// Draft and saved are kept apart: everything below is the draft, and the
// recommendation on the right is computed from the saved profile only. Nothing
// here reaches a chart until ENTER STATS succeeds.
function StatsPanel({
  initialProfile,
  imperial,
  onUnitsChange,
  onSaved,
  onDirtyChange,
}: {
  initialProfile: Doc<"bodyProfile"> | null
  imperial: boolean
  onUnitsChange: (units: "IMPERIAL" | "METRIC") => void
  /** Called once a save lands — the phone's sheet closes itself on it. */
  onSaved?: () => void
  /** Reports whether the draft differs from what's saved. */
  onDirtyChange?: (dirty: boolean) => void
}) {
  const saveProfile = useDeviceMutation(api.sizing.saveBodyProfile)

  const startsImperial = initialProfile?.units !== "METRIC"

  const [height, setHeight] = useState(() => {
    const cm = typeof initialProfile?.heightCm === "number" ? initialProfile.heightCm : null
    const parts = cm === null ? null : splitFeetInches(cm)
    return {
      feet: parts ? String(parts.feet) : "",
      inches: parts ? String(parts.inches) : "",
      cmText: cm === null ? "" : trim(cm),
      cm,
    }
  })
  const [weight, setWeight] = useState(() => weightField(initialProfile?.weightKg, startsImperial))
  const [sex, setSex] = useState(initialProfile?.sex ?? "")
  const [fitPreference, setFitPreference] = useState(
    initialProfile?.fitPreference ?? "TRUE_TO_SIZE"
  )
  const [tape, setTape] = useState<Record<TapeKey, NumericField>>(() => {
    const next = {} as Record<TapeKey, NumericField>
    for (const field of TAPE_FIELDS) {
      next[field.key] = lengthField(initialProfile?.[field.key], startsImperial)
    }
    return next
  })
  // Open when there is something in it, so a saved measurement is never
  // hidden behind a collapsed header.
  const [showTape, setShowTape] = useState(() =>
    TAPE_FIELDS.some((field) => typeof initialProfile?.[field.key] === "number")
  )
  const [saveState, setSaveState] = useState<"IDLE" | "SAVING" | "SAVED" | "ERROR">("IDLE")
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  // Any edit invalidates both the "CHARTS UPDATED" label and any error left
  // over from a failed attempt, and tells the page the draft has diverged.
  function touched() {
    setSaveState("IDLE")
    setErrorMessage(null)
    onDirtyChange?.(true)
  }

  function setHeightFromImperial(feet: string, inches: string) {
    touched()
    const f = Number(feet)
    const i = Number(inches || "0")
    const cm =
      feet.trim() && Number.isFinite(f) && Number.isFinite(i) ? (f * 12 + i) * IN_TO_CM : null
    setHeight({ feet, inches, cmText: cm === null ? "" : trim(cm), cm })
  }

  function setHeightFromMetric(cmText: string) {
    touched()
    const cm = parseLength(cmText, false)
    const parts = cm === null ? null : splitFeetInches(cm)
    setHeight({
      feet: parts ? String(parts.feet) : "",
      inches: parts ? String(parts.inches) : "",
      cmText,
      cm,
    })
  }

  function setWeightText(text: string) {
    touched()
    setWeight({ text, value: parseWeight(text, imperial) })
  }

  function setTapeText(key: TapeKey, text: string) {
    touched()
    setTape((prev) => ({ ...prev, [key]: { text, value: parseLength(text, imperial) } }))
  }

  function editSex(value: string) {
    touched()
    setSex(value)
  }

  function editFitPreference(value: string) {
    touched()
    setFitPreference(value)
  }

  // Re-derives every displayed string from the stored numbers. Nothing is
  // converted from text here, which is the whole point: see NumericField.
  function switchUnits(toImperial: boolean) {
    if (toImperial === imperial) return
    setHeight((prev) => ({ ...prev }))
    setWeight((prev) => weightField(prev.value, toImperial))
    setTape((prev) => {
      const next = {} as Record<TapeKey, NumericField>
      for (const field of TAPE_FIELDS) next[field.key] = lengthField(prev[field.key].value, toImperial)
      return next
    })
    setSaveState("IDLE")
    setErrorMessage(null)
    onUnitsChange(toImperial ? "IMPERIAL" : "METRIC")
  }

  async function handleSave() {
    setSaveState("SAVING")
    setErrorMessage(null)

    const tapeArgs: Partial<Record<TapeKey, number | null>> = {}
    for (const field of TAPE_FIELDS) {
      // null, not undefined: clearing a box has to clear the stored figure,
      // and the mutation treats an absent field as "leave it alone".
      tapeArgs[field.key] = round1(tape[field.key].value)
    }

    try {
      await saveProfile({
        heightCm: round1(height.cm),
        weightKg: round2(weight.value),
        sex: sex || null,
        units: imperial ? "IMPERIAL" : "METRIC",
        fitPreference,
        ...tapeArgs,
      })
      setSaveState("SAVED")
      onDirtyChange?.(false)
      onSaved?.()
    } catch (error) {
      // The sheet stays open and the draft stays put. Closing it on a failure
      // would hide the one thing that needs acting on, and the previous
      // version did something worse than that: with no catch at all the
      // button sat disabled on "UPDATING..." for good.
      setSaveState("ERROR")
      setErrorMessage(
        error instanceof Error && error.message
          ? error.message
          : "Couldn't save your stats. Check your connection and try again."
      )
    }
  }
  const unitSuffix = imperial ? "IN" : "CM"

  return (
    <div className="p-5 lg:rounded-lg lg:border lg:border-black/10 dark:lg:border-white/10">
      <div className="mb-5 flex items-center justify-between">
        <h2 className="text-xs tracking-widest">YOUR STATS</h2>
        <div className="flex overflow-hidden rounded-md border border-black/10 dark:border-white/10">
          {[
            { imperial: true, label: "IN / LB" },
            { imperial: false, label: "CM / KG" },
          ].map((option) => (
            <button
              key={option.label}
              onClick={() => switchUnits(option.imperial)}
              className={`px-2 py-1 text-[10px] tracking-widest transition-colors duration-200 ${
                imperial === option.imperial
                  ? "bg-black text-white dark:bg-neutral-200 dark:text-black"
                  : "text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <label className={FIELD_CLASS}>
          HEIGHT
          {imperial ? (
            <div className="flex items-center gap-2">
              <input
                inputMode="decimal"
                value={height.feet}
                onChange={(e) => setHeightFromImperial(e.target.value, height.inches)}
                placeholder="5"
                className={`w-full ${INPUT_CLASS}`}
              />
              <span className="text-black/40 dark:text-white/40">ft</span>
              <input
                inputMode="decimal"
                value={height.inches}
                onChange={(e) => setHeightFromImperial(height.feet, e.target.value)}
                placeholder="10"
                className={`w-full ${INPUT_CLASS}`}
              />
              <span className="text-black/40 dark:text-white/40">in</span>
            </div>
          ) : (
            <input
              inputMode="decimal"
              value={height.cmText}
              onChange={(e) => setHeightFromMetric(e.target.value)}
              placeholder="178"
              className={INPUT_CLASS}
            />
          )}
        </label>

        <label className={FIELD_CLASS}>
          WEIGHT ({imperial ? "LB" : "KG"})
          <input
            inputMode="decimal"
            value={weight.text}
            onChange={(e) => setWeightText(e.target.value)}
            placeholder={imperial ? "165" : "75"}
            className={INPUT_CLASS}
          />
        </label>

        <div className={FIELD_CLASS}>
          SIZE RUN
          <div className="flex gap-2">
            {[
              { value: "MALE", label: "MEN'S" },
              { value: "FEMALE", label: "WOMEN'S" },
            ].map((option) => (
              <button
                key={option.value}
                onClick={() => editSex(option.value)}
                className={`flex-1 rounded-md border py-2 text-[10px] tracking-widest transition-colors duration-200 ${
                  sex === option.value
                    ? "border-black bg-black text-white dark:border-neutral-200 dark:bg-neutral-200 dark:text-black"
                    : "border-black/10 text-black/60 hover:text-black dark:border-white/10 dark:text-white/60 dark:hover:text-white"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className={FIELD_CLASS}>
          HOW YOU LIKE IT
          <div className="flex gap-2">
            {FIT_OPTIONS.map((option) => (
              <button
                key={option.value}
                onClick={() => editFitPreference(option.value)}
                className={`flex-1 rounded-md border px-1 py-2 text-[10px] leading-tight tracking-widest transition-colors duration-200 ${
                  fitPreference === option.value
                    ? "border-black bg-black text-white dark:border-neutral-200 dark:bg-neutral-200 dark:text-black"
                    : "border-black/10 text-black/60 hover:text-black dark:border-white/10 dark:text-white/60 dark:hover:text-white"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {/* Optional, and framed as an upgrade rather than a requirement.
            Height and weight are enough to get an answer; a tape measurement
            is what turns that answer from an estimate into a fact. */}
        <div className="border-t border-black/10 pt-4 dark:border-white/10">
          <button
            onClick={() => setShowTape((prev) => !prev)}
            className="flex w-full items-center justify-between text-[10px] tracking-widest text-black/60 transition-colors duration-200 hover:text-black dark:text-white/60 dark:hover:text-white"
          >
            <span>TAPE MEASUREMENTS (OPTIONAL)</span>
            <span>{showTape ? "−" : "+"}</span>
          </button>

          {/* grid-template-rows 0fr → 1fr, the same collapse animation the
              closet's TYPE row uses, because height:auto can't be
              transitioned. */}
          <div
            className="grid transition-all duration-300 ease-out"
            style={{ gridTemplateRows: showTape ? "1fr" : "0fr" }}
          >
            <div className="overflow-hidden">
              <p className="pt-4 text-[10px] leading-relaxed text-black/40 dark:text-white/40">
                Anything you fill in here replaces the estimate made from your
                height and weight.
              </p>
              <div className="flex flex-col gap-3 pt-3">
                {TAPE_FIELDS.map((field) => (
                  <label key={field.key} className={FIELD_CLASS}>
                    {field.label} ({unitSuffix})
                    <input
                      inputMode="decimal"
                      value={tape[field.key].text}
                      onChange={(e) => setTapeText(field.key, e.target.value)}
                      placeholder={field.hint}
                      className={`${INPUT_CLASS} placeholder:text-[10px] placeholder:tracking-normal`}
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* The only commit on this page. Nothing in this panel is written
            until it's pressed — not the measurements, not the fit preference —
            and pressing it is what moves every chart, because a chart's
            recommendation is derived from the stored profile on read rather
            than saved alongside the chart. The finished label says the charts
            updated rather than "SAVED", because that's the part worth
            knowing. */}
        <button
          onClick={handleSave}
          disabled={saveState === "SAVING"}
          className="rounded-md bg-black py-2 text-[10px] tracking-widest text-white transition-opacity duration-200 disabled:opacity-50 dark:bg-neutral-200 dark:text-black"
        >
          {saveState === "SAVING"
            ? "UPDATING..."
            : saveState === "SAVED"
              ? "CHARTS UPDATED"
              : "ENTER STATS"}
        </button>

        {saveState === "ERROR" && errorMessage && (
          <p
            role="alert"
            className="text-[11px] leading-relaxed text-red-500 dark:text-red-400"
          >
            {errorMessage}
          </p>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// One chart
// ---------------------------------------------------------------------------

// The pane. Laid out as a single page of findings rather than a card:
//
//   [chart image]  title · meta                        [chart switcher]
//                  YOUR RECOMMENDED SIZE
//                  S   GOOD FIT   · MEDIUM CONFIDENCE
//                  headline
//                  basis line
//                  CHEST 47" garment / 39.6" you  │  LENGTH 25.7" / REGULAR
//                  ── alternate  │  runs large ──
//   ───────────────────────────────────────────────────────────────────────
//   SIZE CHART     garment / measurements selects      doubling note
//   the table, with the recommended row banded
//   SAVE CHART   DELETE CHART
//
// Everything beside the image is indented to clear it; everything from SIZE
// CHART down runs the full width, which is what makes the top read as a
// verdict and the bottom as the evidence behind it.
function ChartDetail({
  chart,
  imperial,
  isReading,
  callError,
  switcher,
  statsSummary,
  onSave,
  onDelete,
  onOpenImage,
  onGarmentType,
  onBasis,
}: {
  chart: ChartRow
  imperial: boolean
  isReading: boolean
  callError?: string
  /** The chart switcher, rendered by the page and parked in the title row. */
  switcher?: ReactNode
  /** The phone's collapsed stats card. Absent on a laptop, where the full
   *  form has a column of its own. */
  statsSummary?: ReactNode
  onSave: () => void
  onDelete: () => void
  onOpenImage: () => void
  onGarmentType: (value: string) => void
  onBasis: (value: string) => void
}) {
  const fit = chart.fit
  const garmentLabel = garmentLabelFor(chart.garmentType)
  const title =
    [chart.brand, chart.label].filter(Boolean).join(" ") || garmentLabel
  // On a BODY chart the figures describe the body a size is meant to fit, not
  // the garment, so labelling a column GARMENT would be a plain lie.
  const chartSideLabel =
    chart.measurementBasis === "BODY" ? "CHART" : "GARMENT"

  const meta = [
    garmentLabel,
    chart.sizeRun,
    chart.chartUnit ? (chart.chartUnit === "IN" ? "INCHES" : "CM") : null,
  ]
    .filter(Boolean)
    .join(" · ")

  // The two short sentences under the measurements, as a list so the dividers
  // between them can be positional rather than conditional.
  const asides = [
    fit.status === "OK" ? fit.alternateReason : null,
    fit.status === "OK" ? fit.sizingBias : null,
  ].filter((line): line is string => !!line)

  return (
    <article className="animate-fade-in no-scrollbar flex h-full flex-col gap-6 overflow-y-auto pb-4 sm:gap-8">
      {switcher && <div className="flex justify-end lg:hidden">{switcher}</div>}

      {/* ---------------- verdict ---------------- */}
      {/* On a laptop the image sits beside the whole verdict. On a phone it
          sits beside the title only and everything under the title runs the
          full width: a 96px thumbnail beside the recommendation left an empty
          strip under the image and squeezed the verdict into what remained.

          The phone version is a two-column grid whose inner column dissolves
          (display: contents), so the title, the stats card and the verdict
          each become a row of their own — the same elements in the same order,
          placed differently, nothing rendered twice. Every phone class is
          max-sm:, so from 640px up the layout is untouched. */}
      <div className="flex gap-4 max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:gap-y-6 sm:gap-7">
        {chart.imageUrl && (
          <button
            onClick={onOpenImage}
            aria-label="View full size chart"
            className="h-24 w-24 shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-black/10 bg-white max-sm:self-center sm:h-44 sm:w-44 dark:border-white/10"
          >
            <img
              src={chart.imageUrl}
              alt=""
              className="h-full w-full object-cover"
            />
          </button>
        )}

        <div className="flex min-w-0 flex-1 flex-col gap-5 max-sm:contents">
          <div
            className={`flex items-start justify-between gap-6 max-sm:self-center${
              chart.imageUrl ? "" : " max-sm:col-span-2"
            }`}
          >
            <div className="min-w-0">
              {/* Wraps on a phone instead of truncating: beside a thumbnail
                  there's room for about fifteen characters a line, which cut
                  "SAALT STUDIO ABYSS JACKET" off right after the brand. Three
                  lines covers any real product name, at a tighter leading
                  because this was only ever set to be read as one line. */}
              <h2 className="text-xl tracking-[0.12em] max-sm:line-clamp-3 max-sm:leading-tight sm:truncate sm:text-2xl">
                {title.toUpperCase()}
              </h2>
              <p className="mt-1.5 text-[11px] tracking-[0.18em] text-black/40 dark:text-white/40">
                {meta}
              </p>
            </div>
            {/* On a phone the title wraps to two lines and leaves nothing
                beside it, so the switcher moves to a row of its own above —
                rendered there, not here. */}
            {switcher && <div className="hidden shrink-0 lg:block">{switcher}</div>}
          </div>

          {/* The stats the recommendation below was worked out from, ahead of
              it, and the way into the form that changes them: a phone has no
              sidebar, and the header has no stats button. lg:hidden because
              the laptop has the form itself in the column to the left. On a
              tablet it sits in the column beside the image, in the same
              order as the phone. */}
          {statsSummary && (
            <div className="max-sm:col-span-2 lg:hidden">{statsSummary}</div>
          )}

          {/* Everything under the title as one block, so a phone can give it
              the full width as a single grid row. From 640px up the wrapper
              is invisible to the layout — the same 20px rhythm as the column
              it sits in, so the spacing is what it was. */}
          <div className="flex flex-col gap-5 max-sm:col-span-2">
            {isReading && !chart.readAt && (
              <p className="text-sm text-black/40 dark:text-white/40">
                Reading the chart…
              </p>
            )}

            {(chart.readError || callError) && (
              <p className="max-w-3xl text-sm leading-relaxed text-black/60 dark:text-white/60">
                {chart.readError ?? `Couldn't start the read: ${callError}`}
              </p>
            )}

            {fit.status === "OK" && (
              <>
                <div className="flex flex-col gap-3">
                  <p className="text-[10px] tracking-[0.22em] text-black/40 dark:text-white/40">
                    YOUR RECOMMENDED SIZE
                  </p>

                  {/* On a phone the confidence line wraps onto a row of its
                      own (w-full below), and a 20px gap made it read as a
                      separate item rather than a footnote to the size. */}
                  <div className="flex flex-wrap items-center gap-5 max-sm:gap-y-3">
                    <span className="text-5xl leading-none tracking-wide">
                      {fit.recommendedSize}
                    </span>
                    <span className="rounded-full border border-black/25 px-4 py-1.5 text-[11px] tracking-[0.15em] dark:border-white/30">
                      {fit.verdict}
                    </span>
                    <span className="flex w-full items-center gap-2.5 text-[11px] tracking-[0.15em] text-black/40 sm:w-auto sm:border-l sm:border-black/10 sm:pl-5 dark:text-white/40 dark:sm:border-white/10">
                      {/* Three levels, drawn as one dot at three opacities
                          rather than three colours — the rest of this interface
                          is monochrome and a traffic light would be the only
                          hue on the page. */}
                      <span
                        className={`h-1.5 w-1.5 rounded-full bg-black dark:bg-white ${
                          fit.confidence === "HIGH"
                            ? "opacity-100"
                            : fit.confidence === "MEDIUM"
                              ? "opacity-50"
                              : "opacity-25"
                        }`}
                      />
                      {fit.confidence} CONFIDENCE
                    </span>
                  </div>
                </div>

                <div>
                  <p className="max-w-2xl text-lg leading-snug">{fit.headline}</p>
                  <p className="mt-1.5 text-sm text-black/45 dark:text-white/45">
                    {fit.basisLine}
                  </p>
                </div>

                {fit.details.length > 0 && (
                  <div className="flex flex-wrap gap-x-6 gap-y-5 max-sm:grid max-sm:grid-cols-2 sm:gap-x-10">
                    {fit.details.map((detail, index) => (
                      <div
                        key={detail.name}
                        className={
                          // A phone sets these two to a row, so only the right
                          // of each pair takes the divider — a third figure
                          // starts the next row at the left edge, where a rule
                          // would divide it from nothing. A laptop runs them
                          // all in one line and divides every one after the
                          // first, as it always has.
                          index === 0
                            ? undefined
                            : index % 2 === 1
                              ? "border-l border-black/10 pl-6 sm:pl-10 dark:border-white/10"
                              : "sm:border-l sm:border-black/10 sm:pl-10 dark:sm:border-white/10"
                        }
                      >
                        <p className="text-[10px] tracking-[0.2em] text-black/40 dark:text-white/40">
                          {measurementLabel(detail.name)}
                        </p>
                        {/* Two shapes of the same figures. A phone stacks them
                            — big number, then one small line naming both sides
                            — because the desktop row puts two large numbers and
                            three labels on one line, which is about 260px of
                            text and wraps into nonsense at this width. */}
                        <p className="mt-2 hidden items-baseline gap-2 sm:flex">
                          <span className="text-xl tabular-nums">
                            {formatLength(detail.chart, imperial)}
                          </span>
                          <span className="text-[10px] tracking-[0.15em] text-black/40 dark:text-white/40">
                            {chartSideLabel}
                          </span>
                          <span className="px-1 text-black/20 dark:text-white/20">
                            /
                          </span>
                          {detail.yours !== undefined ? (
                            <>
                              <span className="text-xl tabular-nums">
                                {formatLength(detail.yours, imperial)}
                              </span>
                              <span className="text-[10px] tracking-[0.15em] text-black/40 dark:text-white/40">
                                {fit.estimatedFields.includes(detail.name)
                                  ? "YOU (EST)"
                                  : "YOU"}
                              </span>
                            </>
                          ) : (
                            <span className="text-[10px] tracking-[0.15em] text-black/40 dark:text-white/40">
                              {detail.status ?? "—"}
                            </span>
                          )}
                        </p>

                        <div className="sm:hidden">
                          <p className="mt-1.5 text-2xl tabular-nums">
                            {formatLength(detail.chart, imperial)}
                          </p>
                          <p className="mt-1 text-[10px] tracking-[0.1em] text-black/40 dark:text-white/40">
                            {detail.yours !== undefined
                              ? `${chartSideLabel} · YOU ${formatLength(detail.yours, imperial)}${
                                  fit.estimatedFields.includes(detail.name) ? " (EST)" : ""
                                }`
                              : (detail.status ?? chartSideLabel)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {(asides.length > 0 || fit.warnings.length > 0) && (
                  <div className="flex flex-col gap-3 border-t border-black/10 pt-5 dark:border-white/10">
                    {asides.length > 0 && (
                      <div className="flex flex-col gap-2 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-8 sm:gap-y-2">
                        {asides.map((line, index) => (
                          <p
                            key={line}
                            className={
                              index > 0
                                ? "text-black/50 sm:border-l sm:border-black/10 sm:pl-8 dark:text-white/50 dark:sm:border-white/10"
                                : undefined
                            }
                          >
                            {line}
                          </p>
                        ))}
                      </div>
                    )}
                    {fit.warnings.map((warning) => (
                      <p
                        key={warning}
                        className="max-w-3xl text-sm leading-relaxed text-black/50 dark:text-white/50"
                      >
                        {warning}
                      </p>
                    ))}
                  </div>
                )}
              </>
            )}

            {fit.status !== "OK" &&
              !chart.readError &&
              !callError &&
              !isReading && (
                <p className="max-w-2xl text-sm leading-relaxed text-black/50 dark:text-white/50">
                  {fit.reason}
                </p>
              )}
          </div>
        </div>
      </div>

      {/* ---------------- the chart itself ---------------- */}
      {(chart.sizes?.length ?? 0) > 0 && (
        <div className="flex flex-col gap-6 border-t border-black/10 pt-8 dark:border-white/10">
          <h3 className="text-sm tracking-[0.2em]">SIZE CHART</h3>

          <div className="flex flex-wrap items-end gap-x-4 gap-y-5 sm:gap-x-8">
            {/* Both corrections re-pick the size instantly and for free: the
                chart's numbers are already stored and only the assumption
                about what they mean has moved. */}
            <SelectField
              label="GARMENT"
              value={chart.garmentType}
              onChange={onGarmentType}
              options={GARMENT_OPTIONS}
            />
            <SelectField
              label="MEASUREMENTS"
              value={chart.measurementBasis ?? "GARMENT"}
              onChange={onBasis}
              options={[
                { value: "GARMENT", label: "GARMENT" },
                { value: "BODY", label: "BODY" },
              ]}
            />
            <DoublingNote chart={chart} />
          </div>

          <ReadTable
            chart={chart}
            imperial={imperial}
            highlight={fit.status === "OK" ? fit.recommendedSize : undefined}
            notes={fit.status === "OK" ? fit.sizeNotes : undefined}
          />
        </div>
      )}

      {/* Chart-level actions, kept to the end because that's what they are:
          everything above is about the fit, these two are about the chart as
          an object. */}
      <div className="mt-auto flex items-center gap-6 border-t border-black/10 pt-5 dark:border-white/10">
        {/* Saving keeps the measurements that were read off the image — not
            the size it recommends, which is worked out fresh from your stats
            every time this page loads. */}
        {chart.saved ? (
          <span className="text-[11px] tracking-[0.15em] text-black/30 dark:text-white/30">
            SAVED
          </span>
        ) : (
          <button
            onClick={onSave}
            disabled={(chart.sizes?.length ?? 0) === 0}
            className="rounded-full border border-black/25 px-4 py-1.5 text-[11px] tracking-[0.15em] transition-colors duration-200 hover:border-black hover:bg-black hover:text-white disabled:opacity-40 disabled:hover:border-black/25 disabled:hover:bg-transparent disabled:hover:text-current dark:border-white/30 dark:hover:border-white dark:hover:bg-white dark:hover:text-black"
          >
            SAVE CHART
          </button>
        )}
        <button
          onClick={onDelete}
          className="text-[11px] tracking-[0.15em] text-black/40 transition-colors duration-200 hover:text-red-500 dark:text-white/40"
        >
          DELETE CHART
        </button>
      </div>
    </article>
  )
}

/** The chart switcher: a pill that opens the list of every chart you've added.
 *  Lives in the pane's title row rather than the header, so it sits with the
 *  chart it's switching away from. */
function ChartSwitcher({
  charts,
  selectedId,
  open,
  onToggle,
  onSelect,
}: {
  charts: ChartRow[]
  selectedId: Id<"sizeCharts">
  open: boolean
  onToggle: () => void
  onSelect: (id: Id<"sizeCharts">) => void
}) {
  return (
    <div className="relative z-30 flex flex-col items-end">
      {/* Click-away, and it has to live HERE rather than at the page level.
          It used to be a sibling of the whole pane, and the menu was
          unclickable because of it: the pane carries animate-fade-in, a
          forwards-filled opacity animation creates a stacking context, and
          that context has z-index auto — so everything inside the pane,
          including this menu's z-30, was confined below a page-level catcher
          at z-20. Raising the menu's z-index could not fix it; the numbers
          were being compared in different contexts.

          Sitting inside the menu's own stacking context, the ordering is
          local: the catcher takes the default level and the toggle and the
          list sit above it. No ancestor can get between them. */}
      {open && (
        <button
          aria-hidden="true"
          tabIndex={-1}
          onClick={onToggle}
          className="fixed inset-0 cursor-default"
        />
      )}

      <button
        onClick={onToggle}
        aria-expanded={open}
        className="relative z-10 flex items-center gap-2 rounded-full border border-black/15 bg-white px-3.5 py-2 text-[10px] tracking-[0.15em] whitespace-nowrap text-black/50 transition-colors duration-200 hover:border-black/30 hover:text-black dark:border-white/15 dark:bg-neutral-900 dark:text-white/50 dark:hover:border-white/30 dark:hover:text-white"
      >
        <TagIcon />
        <span>ALL CHARTS</span>
        <span className="text-black/25 dark:text-white/25">·</span>
        <span>{charts.length}</span>
        <ChevronIcon open={open} />
      </button>

      {/* Scale-and-fade from the corner it hangs off, matching the SORT BY
          menu on the closet and outfits pages exactly — same 150ms, same
          ease, same scale-95, same always-mounted-but-inert-when-closed. This
          used to use the 0fr → 1fr row collapse the disclosures on this page
          use, which is the right animation for something that pushes content
          down and the wrong one for a menu that floats over it.

          Absolutely positioned so opening it can't resize the title row and
          shove the recommendation down the page. */}
      <div
        aria-hidden={!open}
        className={`absolute top-full right-0 z-10 mt-2 w-60 origin-top-right transition-all duration-150 ease-out ${
          open
            ? "scale-100 opacity-100"
            : "pointer-events-none scale-95 opacity-0"
        }`}
      >
        <ul className="overflow-hidden rounded-lg border border-black/10 bg-white shadow-lg dark:border-white/10 dark:bg-neutral-900">
          {charts.map((chart) => {
            const isSelected = chart._id === selectedId
            return (
              <li key={chart._id}>
                <button
                  onClick={() => onSelect(chart._id)}
                  className={`block w-full px-3.5 py-2.5 text-left text-[10px] tracking-[0.15em] transition-colors duration-150 ${
                    isSelected
                      ? "bg-black/[0.06] text-black dark:bg-white/10 dark:text-white"
                      : "text-black/60 hover:bg-black/[0.03] hover:text-black dark:text-white/60 dark:hover:bg-white/5 dark:hover:text-white"
                  }`}
                >
                  <span className="block truncate">
                    {[chart.brand, chart.label].filter(Boolean).join(" ") ||
                      garmentLabelFor(chart.garmentType)}
                  </span>
                  <span className="mt-1 block text-[9px] text-black/30 dark:text-white/30">
                    {garmentLabelFor(chart.garmentType)}
                    {chart.fit.status === "OK"
                      ? ` · ${chart.fit.recommendedSize}`
                      : ""}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

/** A labelled pill select. The chevron is drawn rather than left to the
 *  browser, because a native one can't be styled and looks foreign here. */
function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
}) {
  return (
    // grow + basis-0 on a phone: two of these then split the row evenly
    // rather than sizing to their longest option and wrapping the second one
    // onto a line of its own.
    <label className="flex grow basis-0 flex-col gap-2 sm:grow-0 sm:basis-auto">
      <span className="text-[10px] tracking-[0.2em] text-black/40 dark:text-white/40">
        {label}
      </span>
      <span className="relative inline-flex">
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
          // h-11 on a phone: 44px is the smallest target you can hit
          // reliably with a thumb, and py-2 alone came to 34.
          className="h-11 w-full appearance-none rounded-full border border-black/15 bg-white py-2 pr-10 pl-4 text-xs tracking-[0.15em] transition-colors duration-200 hover:border-black/30 sm:h-auto sm:w-auto dark:border-white/15 dark:bg-neutral-900 dark:text-white dark:hover:border-white/30"
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <span className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-black/40 dark:text-white/40">
          <ChevronIcon open={false} />
        </span>
      </span>
    </label>
  )
}

/** Names the columns whose figures are double what the image shows, if any.
 *  Sits beside the controls rather than under the table because it explains a
 *  number you are about to read, not one you have already read. */
function DoublingNote({ chart }: { chart: ChartRow }) {
  const names = useMemo(() => {
    const found: string[] = []
    for (const size of chart.sizes ?? []) {
      for (const measurement of size.measurements ?? []) {
        if (measurement.doubled && !found.includes(measurement.name))
          found.push(measurement.name)
      }
    }
    return found
  }, [chart.sizes])

  if (names.length === 0) return null
  return (
    <p className="max-w-sm text-[10px] leading-relaxed tracking-[0.12em] text-black/40 sm:border-l sm:border-black/10 sm:pl-8 dark:text-white/40 dark:sm:border-white/10">
      {names.map(measurementLabel).join(" AND ")} MEASUREMENTS ARE DOUBLED FROM
      THE HALF-WIDTH PRINTED ON THE CHART.
    </p>
  )
}

// The numbers that produced the answer. Always visible rather than hidden
// behind a disclosure: a recommendation you can't check is one you have to
// take on trust, and chart reading is the step most likely to be wrong in a
// way only the person holding the garment can spot.
//
// Every row opens. The recommendation tells you about one size; the question
// it leaves unanswered is what you'd be getting if you picked a different one,
// and that answer is a click away rather than a calculation you do yourself.
function ReadTable({
  chart,
  imperial,
  highlight,
  notes,
}: {
  chart: ChartRow
  imperial: boolean
  highlight?: string
  notes?: { label: string; note: string }[]
}) {
  const [openLabel, setOpenLabel] = useState<string | null>(null)

  const columns = useMemo(() => {
    const seen: string[] = []
    for (const size of chart.sizes ?? []) {
      for (const measurement of size.measurements ?? []) {
        if (!seen.includes(measurement.name)) seen.push(measurement.name)
      }
    }
    return seen
  }, [chart.sizes])

  const noteFor = useMemo(() => {
    const map: Record<string, string> = {}
    for (const entry of notes ?? []) map[entry.label] = entry.note
    return map
  }, [notes])

  // A phone fits SIZE and two measurements. Past that the choice is between
  // columns too narrow to read and a table wider than the screen, and a table
  // you scroll sideways is the one that still answers the question. Two
  // columns or fewer get no floor at all, so the common case never scrolls.
  // Static strings, not a computed width: Tailwind reads the source, so a
  // class built at runtime isn't in the stylesheet.
  const mobileFloor =
    columns.length >= 4
      ? "max-sm:min-w-[32rem]"
      : columns.length === 3
        ? "max-sm:min-w-[26rem]"
        : ""

  return (
    <div className="overflow-x-auto">
      {/* w-full WITHOUT min-w-max, so the columns divide the pane evenly
          instead of each shrinking to its own content and huddling against
          the left edge. min-w gives the whole table a floor instead, and the
          wrapper scrolls below it. The SIZE column is held wide because it
          carries the RECOMMENDED chip. */}
      <table className={`w-full table-fixed text-sm sm:min-w-[34rem] ${mobileFloor}`}>
        <thead>
          <tr className="text-[10px] tracking-[0.2em] text-black/40 dark:text-white/40">
            <th className="w-[38%] py-2 pl-4 text-left font-normal sm:w-[30%]">
              SIZE
            </th>
            {columns.map((column) => (
              <th key={column} className="py-2 text-left font-normal">
                {measurementLabel(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(chart.sizes ?? []).map((size) => {
            const isRecommended = size.label === highlight
            const note = noteFor[size.label]
            const isOpen = openLabel === size.label

            // On a phone the recommended row is a rounded band. A <tr> can't
            // take a border-radius, so below 640px the fill moves off the row
            // and onto its cells, and the outer two round their corners. The
            // bottom corners square off while the note underneath is open, so
            // the band runs on into it unbroken. All max-sm: — from 640px up
            // the row carries the fill exactly as it did.
            const band = isRecommended
              ? "max-sm:bg-black/[0.05] dark:max-sm:bg-white/[0.07]"
              : ""
            const bandClosed = !(note && isOpen)
            const firstCorner = isRecommended
              ? bandClosed
                ? "max-sm:rounded-l"
                : "max-sm:rounded-tl"
              : ""
            const lastCorner = isRecommended
              ? bandClosed
                ? "max-sm:rounded-r"
                : "max-sm:rounded-tr"
              : ""

            return (
              <Fragment key={size.label}>
                <tr
                  // role/tabIndex rather than a real <button>: a button can't
                  // wrap table cells, and splitting the row into one button
                  // per cell would read as five controls to a screen reader
                  // where there is one.
                  role={note ? "button" : undefined}
                  tabIndex={note ? 0 : undefined}
                  aria-expanded={note ? isOpen : undefined}
                  onClick={
                    note
                      ? () => setOpenLabel(isOpen ? null : size.label)
                      : undefined
                  }
                  onKeyDown={
                    note
                      ? (event) => {
                          if (event.key !== "Enter" && event.key !== " ")
                            return
                          event.preventDefault()
                          setOpenLabel(isOpen ? null : size.label)
                        }
                      : undefined
                  }
                  className={`transition-colors duration-150 ${
                    note ? "cursor-pointer" : ""
                  } ${
                    isRecommended
                      ? "sm:bg-black/[0.05] dark:sm:bg-white/[0.07]"
                      : `border-t border-black/[0.06] dark:border-white/[0.06] ${
                          note
                            ? "hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                            : ""
                        }`
                  }`}
                >
                  {/* h-13 is a minimum on a table cell, not a cap: ordinary
                      rows come out at 52px, which is a thumb, and the
                      recommended row is free to be taller than that for the
                      chip it carries. The laptop keeps the rows it had. */}
                  <td className={`h-13 py-3 pl-4 sm:h-auto ${band} ${firstCorner}`}>
                    {/* One row of three on a laptop. On a phone, a small grid
                        instead: the size and its chevron on the first line and
                        RECOMMENDED pinned to a line of its own underneath,
                        sized to its text. The previous version broke the line
                        with a full-width flex basis, which also stretched the
                        chip right across the cell and into the CHEST column. */}
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 max-sm:grid max-sm:grid-cols-[auto_auto_1fr] sm:gap-x-3">
                      <span className="tracking-[0.15em]">{size.label}</span>
                      {isRecommended && (
                        <span className="rounded-full border border-black/20 px-2 py-0.5 text-[9px] tracking-[0.15em] max-sm:col-span-full max-sm:row-start-2 max-sm:justify-self-start dark:border-white/25">
                          RECOMMENDED
                        </span>
                      )}
                      {note && (
                        <span className="text-black/25 dark:text-white/25">
                          <ChevronIcon open={isOpen} />
                        </span>
                      )}
                    </span>
                  </td>
                  {columns.map((column, columnIndex) => {
                    const measurement = size.measurements?.find(
                      (m) => m.name === column,
                    )
                    // The stored figure and the printed one disagree in
                    // exactly two situations: a half-measure that was
                    // doubled, and a chart printed in the unit you aren't
                    // reading in. Those are the cells where "but the image
                    // says 23.5" is a fair question, so those are the cells
                    // that carry the answer. Everywhere else the number on
                    // screen IS the number on the chart and a tooltip
                    // repeating it would only be something to read out.
                    const printedDiffers =
                      measurement?.doubled === true ||
                      (chart.chartUnit ?? "CM") !== (imperial ? "IN" : "CM")
                    const printed =
                      printedDiffers && typeof measurement?.printedValue === "number"
                        ? `Chart prints ${trim(measurement.printedValue)}${
                            (chart.chartUnit ?? "CM") === "IN" ? '"' : "cm"
                          }`
                        : undefined
                    return (
                      <td
                        key={column}
                        title={printed}
                        className={`h-13 py-3 tabular-nums sm:h-auto ${band} ${
                          columnIndex === columns.length - 1 ? lastCorner : ""
                        }`}
                      >
                        {formatLength(measurement?.value, imperial)}
                      </td>
                    )
                  })}
                </tr>

                {note && (
                  <tr
                    className={
                      isRecommended
                        ? "sm:bg-black/[0.05] dark:sm:bg-white/[0.07]"
                        : undefined
                    }
                  >
                    <td
                      colSpan={columns.length + 1}
                      className={
                        isRecommended
                          ? "p-0 max-sm:rounded-b max-sm:bg-black/[0.05] dark:max-sm:bg-white/[0.07]"
                          : "p-0"
                      }
                    >
                      {/* Same 0fr → 1fr collapse as every other disclosure on
                          the page. It has to sit inside the cell rather than
                          on the row itself, because a <tr> can't be a grid
                          without dropping out of the table layout and taking
                          the column alignment with it. */}
                      <div
                        className="grid transition-all duration-300 ease-out"
                        style={{ gridTemplateRows: isOpen ? "1fr" : "0fr" }}
                      >
                        <div className="overflow-hidden">
                          <p className="max-w-2xl pb-4 pl-4 text-[13px] leading-relaxed text-black/55 dark:text-white/55">
                            {note}
                          </p>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
