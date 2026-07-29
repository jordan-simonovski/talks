# talks

Static site of talk decks, deployed on Vercel. No framework and no
`package.json`; the only build step renders slide images (see Slide images).

```
index.html                 landing page, one card per talk
assets/deck-shell.{css,js} shared viewer chrome for every deck
tools/build-slides.mjs     build entry point: renders any missing slides
tools/export-slides.mjs    renders one talk's slides to PNGs
<talk>/index.html          per-talk stub (13 lines)
<talk>/deck.html           the Claude Design export, untouched
<talk>/slides/NN.png       slide images, generated (gitignored)
```

## Adding a talk

1. Save the Claude Design export as `<talk>/deck.html`. It must be a top-level
   directory — `tools/build-slides.mjs` and `.gitignore` both scan one level
   deep, so a nested talk would ship without slide images.
2. Copy an existing `<talk>/index.html` and change the `<title>` and
   description. It needs nothing else — the shell builds the viewer and reads the
   slide count from the deck. Keep the `viewport-fit=cover` in the viewport meta;
   the controls use it to clear the iPhone home bar.
3. Add a card to the landing `index.html`.

Slide images are generated at deploy time, so there is no export step to
remember. To see them locally, run `node tools/build-slides.mjs`.

## Updating a deck

Overwrite `<talk>/deck.html` with the new export. The export is never edited, so
there is nothing to re-apply — that is the reason the viewer lives in a wrapper
rather than being patched into the deck.

Locally, delete `<talk>/slides/` and re-run `node tools/build-slides.mjs` to
re-render (it skips a talk that already has a non-empty `slides/`).

## What the shell adds

The deck export already handles arrow keys, `R` to reset, tap-to-advance, and its
own thumbnail rail. The shell adds what a published deck needs on top:

- prev/next and a slide counter that stay visible (the deck's own overlay flashes
  on each slide change and then fades)
- copy the current slide to the clipboard, for pasting into social posts
- download the current slide as a PNG
- a fullscreen toggle, and a toggle to hide the thumbnail rail
- slide deep links: `/<talk>#12` opens on slide 12

Copy and download read `<talk>/slides/NN.png` and only appear once a `HEAD`
request for slide 1 succeeds, so a deck without images still works. They serve
pre-rendered files rather than rasterizing in the browser because an
SVG/`foreignObject` snapshot doesn't load the deck's bundled webfonts — the type
would silently fall back to a system font.

## Slide images

Generated at deploy time and gitignored, so ~13MB of PNGs per deck stays out of
git history. `vercel.json` runs `tools/build-slides.mjs`, which renders any talk
without a populated `slides/` — about 26s for this 53-slide deck.

`export-slides.mjs` does the rendering: it drives Chrome over CDP using Node's
built-in WebSocket, so there's no dependency to install. It captures at the
deck's design size (1920x1080), hides anything the deck marks `.export-hidden`,
and freezes animations so captures are deterministic. `build-slides.mjs` finds a
local Chrome, or downloads a pinned one via `@puppeteer/browsers` on a build
machine that has none.

```sh
node tools/build-slides.mjs                      # all talks missing images
node tools/export-slides.mjs <talk> --scale 2    # 3840x2160
node tools/export-slides.mjs <talk> --settle 800 # slower-settling slides
CHROME_PATH=/path/to/Chrome node tools/export-slides.mjs <talk>
```

The build step is deliberately non-fatal: if rendering fails the deploy still
succeeds and the deck works, just without the copy/download buttons. **So a
failure is silent — check the build log for `build-slides:` lines if those
buttons go missing.**

Two known costs and risks:

- **Vercel does not cache any of this.** Build caching is framework-based and not
  configurable, and this project's framework is "Other", so neither `slides/` nor
  the downloaded browser survives between deploys. Every deploy, preview
  included, re-downloads Chrome (~150MB) and re-renders every slide.
- **Chrome may not launch on Vercel's image.** Amazon Linux 2023 ships most of
  Chrome's dependencies but not `nss`/`nspr`, hence the `installCommand` in
  `vercel.json` (`|| true` so a rejected install can't fail the deploy). If the
  build log shows Chrome failing anyway, the fallback is to drop `*/slides/` from
  `.gitignore`, run `node tools/build-slides.mjs`, and commit the PNGs — at
  ~13MB per deck update.

If deploys get frequent and decks rarely change, committing the images is the
cheaper option overall.

## Analytics

Vercel Web Analytics is wired into `assets/deck-shell.js` (so every talk gets it)
and the landing `index.html`. The `/_vercel/insights/script.js` route only serves
once Web Analytics is enabled for the project in the Vercel dashboard; until then
it 404s harmlessly.
