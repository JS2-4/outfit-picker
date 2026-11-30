# Wardrober

A digital closet. Photograph each item of clothing you own, and the app removes
the background, catalogues the piece, and helps you assemble and rate outfits
from it.

Built with Next.js, Convex and the Anthropic API.

<!-- Add 2-3 screenshots here: the closet grid, an item detail page, the outfit
     builder. They do more for a reader than any paragraph below. -->

## What it does

- **Catalogue.** Upload a photo; the background is removed in the browser and
  the garment is filed by category and type.
- **Analyse.** Claude tags colour, material, silhouette and brand, and suggests
  complementary colours for the rest of an outfit.
- **Fragrances** get their own treatment: note pyramid, longevity, projection,
  and when to wear them, grounded with live web search.
- **Build outfits** from the catalogue and have them scored across silhouette,
  colour, proportion, cohesion, and footwear/accessories.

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

The API keys stay on the Convex deployment; Vercel never needs them. With the
URL from `.env.local`, the site uses the same Convex deployment as
`npx convex dev`, so the live site and local development share one closet.
Convex's guide to hosting on Vercel covers giving the site a production
deployment of its own.

There's no sign-in yet (see below), so anyone who finds the site can use it.
Until there is, turn on Vercel Authentication under Settings → Deployment
Protection with All Deployments selected, so the site only opens for you.

## Status

A personal project, still in progress. There is no authentication yet, so all
data is shared by anyone with access to the deployment — it is built as a
single-user tool.
