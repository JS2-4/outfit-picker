"use client"

// The line drawing on the outfit builder. It's one picture per part of an
// outfit, stacked: your sketch, cut along each garment (public/outfit-model/).
// A part is drawn plainly when something is picked for it, very faint when
// nothing is, and lit when it's the part being picked, so you can see where
// on the body a piece goes. The female drawing is the same sketch with long
// hair added, until there's a drawing of its own.

export type Body = "MALE" | "FEMALE"
export type ModelPart = "body" | "shirt" | "hoodie" | "jacket" | "pants" | "shoes" | "hat" | "chain" | "bag"

// Every picture is the same size (330x885) and lines up with the others.
const LAYERS: { file: string; part: ModelPart; only?: Body }[] = [
  { file: "face", part: "body" },
  { file: "hands", part: "body" },
  { file: "shirt", part: "shirt" },
  { file: "hoodie", part: "hoodie" },
  { file: "chain", part: "chain" },
  { file: "jacket", part: "jacket" },
  { file: "pants", part: "pants" },
  { file: "shoes", part: "shoes" },
  { file: "hat", part: "hat" },
  { file: "bag", part: "bag" },
  { file: "hair", part: "body", only: "FEMALE" },
]

export function OutfitModel({
  body,
  lit,
  worn,
  label,
  className,
}: {
  body: Body
  // The part being picked, or null to show the whole outfit evenly.
  lit: ModelPart | null
  worn: (part: ModelPart) => boolean
  label: string
  // Sets the height (or positions it); the width follows the drawing.
  className?: string
}) {
  const folder = body === "FEMALE" ? "female" : "male"
  return (
    <div role="img" aria-label={label} className={className} style={{ aspectRatio: "330 / 885" }}>
      <div className="relative h-full w-full">
        {LAYERS.filter((layer) => !layer.only || layer.only === body).map((layer) => {
          const on = lit === layer.part
          const filled = worn(layer.part)
          const opacity = on ? (filled ? 1 : 0.45) : !filled ? 0.2 : lit ? 0.5 : 1
          return (
            <img
              key={layer.file}
              src={`/outfit-model/${folder}/${layer.file}.png`}
              alt=""
              draggable={false}
              className={`pointer-events-none absolute inset-0 h-full w-full select-none transition-[opacity,filter] duration-300 ${
                on ? (filled ? "model-lit" : "model-lit-flat") : ""
              }`}
              style={{ opacity }}
            />
          )
        })}
      </div>
    </div>
  )
}
