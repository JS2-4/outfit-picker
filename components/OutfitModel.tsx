"use client"

import type { CSSProperties } from "react"

// The line drawing on the outfit builder. It's one picture per part of an
// outfit, stacked: your sketch, cut along each garment (public/outfit-model/).
// The part being picked is lit, so you can see where on the body a piece
// goes; the rest of the drawing stays one even grey. The face and hands are
// always drawn, and never lit.

export type ModelPart = "shirt" | "hoodie" | "jacket" | "pants" | "shoes" | "hat" | "chain" | "bag"

// Every picture is the same size (330x885) and lines up with the others.
// The face and hands belong to no part.
const LAYERS: { file: string; part: ModelPart | null }[] = [
  { file: "face", part: null },
  { file: "hands", part: null },
  { file: "shirt", part: "shirt" },
  { file: "hoodie", part: "hoodie" },
  { file: "chain", part: "chain" },
  { file: "jacket", part: "jacket" },
  { file: "pants", part: "pants" },
  { file: "shoes", part: "shoes" },
  { file: "hat", part: "hat" },
  { file: "bag", part: "bag" },
]

export function OutfitModel({
  lit,
  worn,
  label,
  className,
  style,
}: {
  // The part being picked, or null for the whole outfit.
  lit: ModelPart | null
  worn: (part: ModelPart) => boolean
  label: string
  // Set the height (or position it); the width follows the drawing.
  className?: string
  style?: CSSProperties
}) {
  return (
    <div role="img" aria-label={label} className={className} style={{ ...style, aspectRatio: "330 / 885" }}>
      <div className="relative h-full w-full">
        {LAYERS.map((layer) => {
          // Two looks only, so the drawing reads evenly: lit, or one plain
          // grey. Lit is the part being picked (whether or not anything is
          // picked for it yet; the caption says which), or, for the whole
          // outfit, every part with something picked.
          const on = layer.part !== null && (lit === null ? worn(layer.part) : lit === layer.part)
          const opacity = on ? 1 : 0.55
          return (
            <img
              key={layer.file}
              src={`/outfit-model/${layer.file}.png`}
              alt=""
              draggable={false}
              className={`pointer-events-none absolute inset-0 h-full w-full select-none transition-[opacity,filter] duration-300 ${
                on ? "model-lit" : ""
              }`}
              style={{ opacity }}
            />
          )
        })}
      </div>
    </div>
  )
}
