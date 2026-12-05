# Wardrober

A digital closet. Photograph each item of clothing you own, and the app removes
the background, catalogues the piece, and helps you assemble and rate outfits
from it.

Built with Next.js, Convex and the Anthropic API.

<!-- Add 2-3 screenshots here: the closet grid, an item detail page, the outfit
     builder. They do more for a reader than any paragraph below. -->

## What it does

- **Catalogue.** Upload a photo; the background is removed in the browser and
  the garment is filed by the category and type you pick. AI checks the photo
  against them, and asks "did you mean ...?" when it looks like something
  else.
- **Analyse.** Claude tags colour, material, silhouette and brand, writes a
  line about the piece, and suggests complementary colours for the rest of an
  outfit. A piece's page shows them with the pieces in your closet that come
  in those colours, and starts an outfit with it; its PIECE DETAILS has the
  full details, styling and analytics in tabs. Brand and size can be typed in
  from the edit menu.
- **Fragrances** get their own treatment: note pyramid, longevity, projection,
  and when to wear them, grounded with live web search.
- **Build outfits** from the catalogue and have them rated on cohesion,
  silhouette and style, each out of 10 with the reason, averaging to an
  overall score. Each part of an outfit has its own slider (shirt, two
  outerwear layers, pants, footwear, hat, chain, bag), and the part you're
  picking lights up on a line drawing of the model. An outfit needs at least
  a shirt, pants and footwear.

## Stack

| | |
|---|---|
| Frontend | Next.js (App Router), React, TypeScript, Tailwind CSS |
| Backend | Convex — schema, queries, mutations, actions, file storage |
| AI | Anthropic API (Claude), with server-side web search for grounding |
| Images | `@imgly/background-removal` in a Web Worker |
| Photo clean-up | Cloudflare Workers AI (FLUX.2 [klein]), optional |

## Notes on a few decisions

**Validation assumes the model is unreliable.** Analysis output is checked
server-side before it is stored: malformed time ranges are rejected, a
fragrance's projection cannot exceed its longevity, and colour suggestions are
resolved against a fixed palette so the model cannot return a colour the app is
unable to render.

**"I don't know" is a valid answer.** An early version had a validator that
rejected empty fragrance notes, which forced the model to invent them — two
unrelated fragrances came back with identical notes. The fix was an explicit
decline path plus web-search grounding, so the model returns nothing rather
than something plausible and wrong.

**Image processing runs off the main thread.** Background removal, edge
cleanup and content-aware cropping happen in a Web Worker so the interface
stays responsive during an upload. Crop padding is applied by expanding the
output canvas rather than borrowing margin from the source photo, so every
garment ends up at the same scale regardless of how its original was framed.

## Running locally

```bash
npm install
npx convex dev     # first run creates a deployment and writes .env.local
npm run dev        # in a second terminal
```

Set the API keys on the Convex deployment (they are read server-side and never
reach the browser):

```bash
npx convex env set ANTHROPIC_API_KEY sk-ant-...
# Optional, for ENHANCE PHOTOS (Cloudflare Workers AI, free daily allowance):
npx convex env set CLOUDFLARE_ACCOUNT_ID <account id>
npx convex env set CLOUDFLARE_API_TOKEN <token with Workers AI permission>
```

### Closets, devices and AI

There's no sign-in. Each browser makes up a long random key the first time it
opens the app and sends it with every call, and the server only ever shows a
browser the closet that goes with its key (`convex/device.ts`). So everyone
who opens the site gets a closet of their own, and nobody can reach anyone
else's.

- **Recovery code.** SETTINGS shows the key as a recovery code. Typed into any
  browser, it opens the same closet: that's how a browser whose data was
  cleared gets its closet back, and how two devices can share one. Keep it
  private, since it's the key to the closet.
- **AI.** Analysis, outfit scores, size-chart reading and photo clean-up are on
  for everyone, and run on your Anthropic and Cloudflare accounts, so anyone
  with the link can use them on your bill. A monthly spend limit in the
  Anthropic console caps what that can cost. Each device can keep up to 300
  pieces and 30 size charts, so nobody passing through can fill your free
  Convex storage.
- **The closet from before.** Documents from before each device had its own
  closet have no owner and are hidden from everyone. To bring them into your
  closet, copy its recovery code from SETTINGS and run
  `npx convex run ai:claimOldCloset '{"code": "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"}'`.
- **Backups** are of one device's closet and can be restored on any device,
  or on another copy of the app.

`localhost` and the deployed site are different browsers as far as this goes:
use the recovery code to open the same closet on both.

### Background-removal model

Photos are cut out in the browser by `@imgly/background-removal`, using about
100MB of model files that the app serves itself from `public/bg-removal/` (see
`BG_REMOVAL_PUBLIC_PATH` in `app/photoPipeline.ts`). They aren't in this
repository: `scripts/fetch-bg-removal.mjs` downloads them from imgly's CDN,
checks each file's SHA-256 and puts them in place. It runs on its own before
`npm run dev` and `npm run build`, so a fresh clone needs network access once
and none after that.

## Deploying

It deploys to Vercel as an ordinary Next.js project:

1. Import the GitHub repository at [vercel.com/new](https://vercel.com/new) and
   keep the settings Vercel detects.
2. Add one environment variable, `NEXT_PUBLIC_CONVEX_URL`, set to the URL in
   `.env.local`.
3. Deploy. The build fetches the background-removal model the same way
   `npm run build` does locally, and every push to `main` deploys again.

The API keys stay on the Convex deployment; Vercel never needs them. With the URL from `.env.local`, the site uses the same Convex
deployment as `npx convex dev`, and Convex's guide to hosting on Vercel covers
giving it a production deployment of its own. Changes under `convex/` go live
when `npx convex dev` pushes them, not when Vercel builds, so push both when a
change touches both.

The site can be public: each visitor gets a closet of their own, and the AI
features run for all of them on your accounts (see "Closets, devices and
AI").

## Status

A personal project, still in progress. There are no accounts: a closet belongs
to the browser that made it, and moves between devices with its recovery code
or a backup.
