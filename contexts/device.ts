"use client"

import { useCallback, useSyncExternalStore } from "react"
import { useAction, useMutation, useQuery } from "convex/react"
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server"
import { api } from "@/convex/_generated/api"

// This browser's private key. Every Convex call carries it, and the server
// only ever shows a browser the closet that goes with its key, so each device
// has a closet of its own with no sign-in (see convex/device.ts).
//
// It's made up here the first time the app opens and kept in localStorage.
// That can be cleared, so SETTINGS shows the key as a RECOVERY CODE: typed
// into any browser, it opens the same closet. That's also how two of your own
// devices can share one closet.

const STORAGE_KEY = "wardroberDevice"
const SWITCHED = "wardrober:device-switched"
// Crockford base32: no I, L, O or U, so a code copied by hand reads back right.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const KEY_FORMAT = /^[0-9A-HJKMNP-TV-Z]{25}$/

function newKey(): string {
  // 25 characters from 32: 125 random bits. 256 divides evenly by 32, so
  // `& 31` keeps every character equally likely.
  const bytes = crypto.getRandomValues(new Uint8Array(25))
  let key = ""
  for (const byte of bytes) key += ALPHABET[byte & 31]
  return key
}

/** The key in a recovery code as typed, forgiving case, dashes and look-alikes. */
export function parseRecoveryCode(text: string): string | null {
  const key = text
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
  return KEY_FORMAT.test(key) ? key : null
}

/** "ABCDE-FGHJK-MNPQR-STVWX-YZ012" */
export const formatRecoveryCode = (key: string) => key.replace(/(.{5})(?=.)/g, "$1-")

let current: string | null = null

function readKey(): string {
  if (current) return current
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && KEY_FORMAT.test(saved)) current = saved
    else {
      current = newKey()
      localStorage.setItem(STORAGE_KEY, current)
    }
  } catch {
    // Storage is blocked (some private modes): a key for this visit only.
    current ??= newKey()
  }
  return current
}

function subscribe(onChange: () => void): () => void {
  // Another tab switched to a different code.
  function onStorage(event: StorageEvent) {
    if (event.key !== STORAGE_KEY && event.key !== null) return
    current = null
    onChange()
  }
  window.addEventListener("storage", onStorage)
  window.addEventListener(SWITCHED, onChange)
  return () => {
    window.removeEventListener("storage", onStorage)
    window.removeEventListener(SWITCHED, onChange)
  }
}

/** This browser's key, or null while rendering on the server. */
export function useDevice(): string | null {
  return useSyncExternalStore(subscribe, readKey, () => null)
}

/** Points this browser at another closet, by its recovery code. */
export function switchDevice(key: string): void {
  if (!KEY_FORMAT.test(key)) throw new Error("Not a recovery code")
  localStorage.setItem(STORAGE_KEY, key)
  current = key
  window.dispatchEvent(new Event(SWITCHED))
}

// useQuery, useMutation and useAction, with the key added to every call. The
// rest of the arguments are as before, and the key is never passed by hand.
type Ref<Kind extends "query" | "mutation" | "action"> = FunctionReference<Kind, "public">
type Args<F extends Ref<"query" | "mutation" | "action">> = Omit<FunctionArgs<F>, "device">
// Optional when the key is all a function takes, like generateUploadUrl().
type ArgList<F extends Ref<"query" | "mutation" | "action">> = object extends Args<F>
  ? [args?: Args<F>]
  : [args: Args<F>]

export function useDeviceQuery<Q extends Ref<"query">>(
  query: Q,
  ...[args]: ArgList<Q> | ["skip"]
): FunctionReturnType<Q> | undefined {
  const device = useDevice()
  const ready = device !== null && args !== "skip"
  return useQuery(query as Ref<"query">, (ready ? { ...args, device } : "skip") as never)
}

const notReady = () => Promise.reject(new Error("This page is still starting up. Try again in a moment."))

export function useDeviceMutation<M extends Ref<"mutation">>(mutation: M) {
  const device = useDevice()
  const run = useMutation(mutation) as unknown as (args: object) => Promise<FunctionReturnType<M>>
  return useCallback(
    (...[args]: ArgList<M>): Promise<FunctionReturnType<M>> =>
      device ? run({ ...args, device }) : notReady(),
    [device, run]
  )
}

export function useDeviceAction<A extends Ref<"action">>(action: A) {
  const device = useDevice()
  const run = useAction(action) as unknown as (args: object) => Promise<FunctionReturnType<A>>
  return useCallback(
    (...[args]: ArgList<A>): Promise<FunctionReturnType<A>> =>
      device ? run({ ...args, device }) : notReady(),
    [device, run]
  )
}

/**
 * Whether AI is on for this device (convex/ai.ts). `ready` is false until the
 * server has said, and AI controls stay hidden until then, so they never
 * flash up on a device that turns out not to have it.
 */
export function useAi(): { on: boolean; ready: boolean; configured: boolean } {
  const status = useDeviceQuery(api.ai.aiStatus)
  return {
    on: status?.unlocked ?? false,
    ready: status !== undefined,
    configured: status?.configured ?? false,
  }
}
