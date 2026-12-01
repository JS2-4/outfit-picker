"use client"

import { useState } from "react"
import { ConvexError } from "convex/values"
import { api } from "@/convex/_generated/api"
import { useTheme } from "@/contexts/ThemeContext"
import { FONT_OPTIONS, useFont } from "@/contexts/FontContext"
import {
  formatRecoveryCode,
  parseRecoveryCode,
  switchDevice,
  useAi,
  useDevice,
  useDeviceMutation,
} from "@/contexts/device"

const smallButton =
  "self-start text-[10px] tracking-widest text-black/60 underline-offset-4 transition-colors duration-200 hover:text-black hover:underline disabled:opacity-40 dark:text-white/60 dark:hover:text-white"

const field =
  "min-w-0 flex-1 border border-black/10 bg-white px-2 py-2 text-sm dark:border-white/10 dark:bg-neutral-900 dark:text-white"

const filledButton =
  "bg-black px-3 py-2 text-[10px] tracking-widest text-white disabled:opacity-40 dark:bg-neutral-200 dark:text-black"

// AI (analysis, outfit scores, size-chart reading, photo clean-up) runs on
// the owner's accounts, so it's off on a device until it's unlocked here with
// the passcode set in Convex (convex/ai.ts). Unlocking the first time also
// moves the closet from before each device had its own onto this device.
function AiSection() {
  const ai = useAi()
  const unlockAi = useDeviceMutation(api.ai.unlockAi)
  const [entering, setEntering] = useState(false)
  const [passcode, setPasscode] = useState("")
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)

  async function unlock(event: React.FormEvent) {
    event.preventDefault()
    if (!passcode || busy) return
    setBusy(true)
    setNote(null)
    try {
      const { moved } = await unlockAi({ passcode })
      setPasscode("")
      setEntering(false)
      setNote({
        text: moved > 0 ? "AI IS ON. YOUR EXISTING CLOSET IS NOW ON THIS DEVICE." : "AI IS ON FOR THIS DEVICE",
        error: false,
      })
    } catch (error) {
      setNote({
        text:
          error instanceof ConvexError && typeof error.data === "string"
            ? error.data.toUpperCase()
            : "COULDN'T UNLOCK. TRY AGAIN",
        error: true,
      })
    }
    setBusy(false)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-sm tracking-widest text-black/70 dark:text-white/70">AI</span>
        <span className="text-[10px] tracking-widest text-black/40 dark:text-white/40">
          {!ai.ready ? "" : ai.on ? "ON FOR THIS DEVICE" : "OFF"}
        </span>
      </div>
      {ai.ready && !ai.on && !entering && ai.configured && (
        <button type="button" onClick={() => setEntering(true)} className={smallButton}>
          UNLOCK WITH PASSCODE
        </button>
      )}
      {ai.ready && !ai.on && !ai.configured && (
        <p className="text-[10px] leading-relaxed tracking-widest text-black/40 dark:text-white/40">
          NEEDS AN AI_PASSCODE SET IN CONVEX
        </p>
      )}
      {entering && !ai.on && (
        <form onSubmit={unlock} className="flex gap-2">
          <input
            type="password"
            autoComplete="current-password"
            aria-label="AI passcode"
            placeholder="PASSCODE"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            className={field}
            autoFocus
          />
          <button type="submit" disabled={!passcode || busy} className={filledButton}>
            {busy ? "…" : "UNLOCK"}
          </button>
        </form>
      )}
      {note && (
        <p
          role={note.error ? "alert" : undefined}
          className={`text-[10px] leading-relaxed tracking-widest ${
            note.error ? "text-red-500" : "text-black/40 dark:text-white/40"
          }`}
        >
          {note.text}
        </p>
      )}
    </div>
  )
}

// This browser's key, shown as a code (contexts/device.ts). Typed into any
// browser, it opens this same closet: that's how a cleared browser gets its
// closet back, and how two of your devices can share one.
function RecoveryCodeSection() {
  const device = useDevice()
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [code, setCode] = useState("")
  const [error, setError] = useState<string | null>(null)
  if (!device) return null
  const formatted = formatRecoveryCode(device)

  async function copy() {
    try {
      await navigator.clipboard.writeText(formatted)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setShown(true) // no clipboard here: show it to copy by hand
    }
  }

  function switchToCode(event: React.FormEvent) {
    event.preventDefault()
    const key = parseRecoveryCode(code)
    if (!key) return setError("THAT ISN'T A RECOVERY CODE")
    if (key === device) return setError("THAT'S THIS DEVICE'S CODE ALREADY")
    try {
      switchDevice(key)
    } catch {
      return setError("THIS BROWSER WON'T KEEP IT. TRY OUTSIDE PRIVATE BROWSING")
    }
    // A full reload onto the closet's front page, so nothing on screen (or
    // held in memory, like uploads in progress) carries over from the
    // previous closet.
    window.location.assign(window.location.origin)
  }

  return (
    <div className="flex flex-col gap-3">
      <span className="text-sm tracking-widest text-black/70 dark:text-white/70">RECOVERY CODE</span>
      <p className="text-[10px] leading-relaxed tracking-widest text-black/40 dark:text-white/40">
        OPENS THIS CLOSET IN ANY BROWSER, AND BRINGS IT BACK IF THIS ONE&apos;S DATA IS CLEARED.
        KEEP IT PRIVATE: IT&apos;S THE KEY TO YOUR CLOSET.
      </p>
      <div className="flex items-center gap-4">
        {shown ? (
          <code className="select-all font-mono text-xs tracking-wider text-black dark:text-white">
            {formatted}
          </code>
        ) : (
          <button type="button" onClick={() => setShown(true)} className={smallButton}>
            SHOW
          </button>
        )}
        <button type="button" onClick={copy} className={smallButton}>
          {copied ? "COPIED" : "COPY"}
        </button>
      </div>
      {switching ? (
        <form onSubmit={switchToCode} className="flex flex-col gap-2">
          <input
            aria-label="Recovery code"
            placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
            value={code}
            onChange={(e) => {
              setCode(e.target.value)
              setError(null)
            }}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            className={`${field} font-mono text-xs`}
            autoFocus
          />
          <p className="text-[10px] leading-relaxed tracking-widest text-black/40 dark:text-white/40">
            THIS BROWSER WILL SHOW THAT CODE&apos;S CLOSET INSTEAD. COPY THIS ONE&apos;S CODE FIRST
            IF YOU&apos;LL WANT IT BACK.
          </p>
          {error && (
            <p role="alert" className="text-[10px] tracking-widest text-red-500">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button type="submit" disabled={!code} className={filledButton}>
              SWITCH
            </button>
            <button
              type="button"
              onClick={() => {
                setSwitching(false)
                setCode("")
                setError(null)
              }}
              className="border border-black/10 px-3 py-2 text-[10px] tracking-widest dark:border-white/10"
            >
              CANCEL
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setSwitching(true)} className={smallButton}>
          USE ANOTHER CODE
        </button>
      )}
    </div>
  )
}

function SettingsModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean
  onClose: () => void
}) {
  const { darkMode, toggleDarkMode } = useTheme()
  const { font, setFont } = useFont()

  return (
    <div
      aria-hidden={!isOpen}
      onClick={onClose}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/20 transition-opacity duration-200 ${
        isOpen ? "opacity-100" : "pointer-events-none opacity-0"
      }`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[calc(100dvh-2rem)] w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-6 overflow-y-auto bg-white p-8 shadow-lg transition-all duration-200 ease-out dark:bg-neutral-900 ${
          isOpen ? "scale-100 opacity-100" : "scale-95 opacity-0"
        }`}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium tracking-widest text-black dark:text-white">
            SETTINGS
          </h2>
          <button
            onClick={onClose}
            aria-label="Close settings"
            className="text-2xl leading-none text-black dark:text-white"
          >
            ×
          </button>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-sm tracking-widest text-black/70 dark:text-white/70">
            DARK MODE
          </span>
          <button
            role="switch"
            aria-checked={darkMode}
            onClick={toggleDarkMode}
            className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ${
              darkMode ? "bg-black dark:bg-white" : "bg-neutral-300 dark:bg-neutral-700"
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${
                darkMode ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Stacked rather than label-left/control-right like DARK MODE above.
            Measured at the modal's 360px: four options leave the pill 234px
            wide against 294px of usable width, which fits — but only by
            wrapping onto a second line inside its own border, so the pill
            reads as broken next to a single-line label. Putting the label on
            its own line gives the group the full width, and it stays on one
            line at 274px. Adding a fifth face will need this revisited. */}
        <div className="flex flex-col items-start gap-3">
          <span className="text-sm tracking-widest text-black/70 dark:text-white/70">
            FONT
          </span>

          {/* Each option's label is set in its own typeface, so the control
              doubles as the specimen — you can see the difference between them
              before committing to one, instead of switching and judging
              afterwards. */}
          <div
            role="radiogroup"
            aria-label="Font"
            className="flex items-center gap-1 rounded-full border border-black/10 p-1 dark:border-white/10"
          >
            {FONT_OPTIONS.map((option) => {
              const active = font === option.value
              return (
                <button
                  key={option.value}
                  role="radio"
                  aria-checked={active}
                  onClick={() => setFont(option.value)}
                  style={{ fontFamily: option.preview }}
                  className={`rounded-full px-2.5 py-1 text-[10px] tracking-widest transition-colors duration-200 ${
                    active
                      ? "bg-black text-white dark:bg-white dark:text-black"
                      : "text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
                  }`}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="border-t border-black/10 dark:border-white/10" />
        <AiSection />
        <div className="border-t border-black/10 dark:border-white/10" />
        <RecoveryCodeSection />
      </div>
    </div>
  )
}

export { SettingsModal }
export default SettingsModal