# talks

Static site of talk decks, deployed on Vercel. No build step, no dependencies.

```
index.html                 landing page, one card per talk
assets/deck-shell.{css,js} shared viewer chrome for every deck
tools/export-slides.mjs    renders each slide to a PNG
<talk>/index.html          per-talk stub (~12 lines)
<talk>/deck.html           the Claude Design export, untouched
<talk>/slides/NN.png       exported slide images
```

## Adding a talk

1. Save the Claude Design export as `<talk>/deck.html`.
2. Copy an existing `<talk>/index.html` and change the `<title>` and description.
   It needs nothing else — the shell builds the viewer and reads the slide count
   from the deck itself.
3. Export the slide images:

   ```sh
   node tools/export-slides.mjs <talk>
   ```

4. Add a card to the landing `index.html`.

## Updating a deck

Overwrite `<talk>/deck.html` with the new export, then re-run
`export-slides.mjs`. The export is never edited, so there is nothing to
re-apply — that is the reason the viewer lives in a wrapper rather than being
patched into the deck.

## What the shell adds

The deck export already handles arrow keys, `R` to reset, and its own thumbnail
rail. The shell adds what a published deck needs on top of that:

- prev/next and a slide counter that stay visible on a touch screen (the deck's
  own overlay only fades in on mousemove, so a phone never shows it)
- copy the current slide to the clipboard, for pasting into social posts
- download the current slide as a PNG
- a fullscreen toggle, and a toggle to hide the thumbnail rail
- slide deep links: `/<talk>#12` opens on slide 12

Copy and download read `<talk>/slides/NN.png` and hide themselves if those
files aren't there, so a deck without exported images still works. They serve
pre-rendered files rather than rasterizing in the browser because an
SVG/`foreignObject` snapshot doesn't load the deck's bundled webfonts — the
type would silently fall back to a system font.

## Slide export notes

`export-slides.mjs` drives your installed Chrome over CDP using Node's built-in
WebSocket, so there's nothing to install. It captures at the deck's own design
size (1920x1080), hides anything the deck marks `.export-hidden`, and freezes
animations so captures are deterministic.

```sh
node tools/export-slides.mjs <talk> --scale 2    # 3840x2160
node tools/export-slides.mjs <talk> --settle 800 # slower-settling slides
CHROME_PATH=/path/to/Chrome node tools/export-slides.mjs <talk>
```

Roughly 250KB per slide, so a 50-slide deck adds ~13MB to the repo. Each
re-export rewrites every PNG, so that cost repeats in git history — worth
watching if decks are updated often.

## Analytics

Vercel Web Analytics is wired into `assets/deck-shell.js` (so every talk gets it)
and the landing `index.html`. The `/_vercel/insights/script.js` route only
serves once Web Analytics is enabled for the project in the Vercel dashboard;
until then it 404s harmlessly.
