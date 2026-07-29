// Viewer chrome for an exported Claude Design deck.
//
// A talk page needs nothing but the stylesheet and this script — it builds the
// iframe and controls itself, and reads the slide count from the deck. Layout:
//
//   /<talk>/index.html   this shell
//   /<talk>/deck.html    the deck export, untouched (so a re-export just
//                        overwrites it and nothing here needs re-applying)
//   /<talk>/slides/NN.png  optional, from tools/export-slides.mjs — the
//                        copy/download buttons appear only once these exist
(() => {
  // Tolerate both /talk and /talk/ — Vercel's cleanUrls serves the former, where
  // a relative 'deck.html' would resolve to the site root instead.
  const talk = location.pathname.replace(/\/(index\.html)?$/, '');
  const slug = talk.split('/').filter(Boolean).pop() || 'slide';
  const deckUrl = `${talk}/deck.html`;
  const slidesDir = `${talk}/slides`;

  // --- markup ---
  const frame = document.createElement('iframe');
  frame.id = 'deck-frame';
  frame.title = document.title || 'Slides';

  const bar = document.createElement('div');
  bar.id = 'bar';
  bar.hidden = true;
  bar.innerHTML = `
    <button id="prev" title="Previous slide (left arrow)" aria-label="Previous slide">&lsaquo;</button>
    <span id="count">-</span>
    <button id="next" title="Next slide (right arrow)" aria-label="Next slide">&rsaquo;</button>
    <button id="copy" title="Copy this slide as an image" aria-label="Copy this slide as an image" hidden>&#10697;</button>
    <button id="save" title="Download this slide as a PNG" aria-label="Download this slide as a PNG" hidden>&darr;</button>
    <button id="rail" title="Show/hide slide rail" aria-label="Show or hide slide rail">&#9646;</button>
    <button id="full" title="Fullscreen" aria-label="Enter fullscreen">&#10530;</button>`;

  const toast = document.createElement('div');
  toast.id = 'toast';

  document.body.append(frame, bar, toast);
  const $ = (id) => document.getElementById(id);
  const count = $('count'), railBtn = $('rail'), fullBtn = $('full');
  const copyBtn = $('copy'), saveBtn = $('save');

  let stage = null;
  let pad;
  let toastTimer;
  let findTimer;

  const flash = (msg) => {
    toast.textContent = msg;
    toast.setAttribute('data-show', '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.removeAttribute('data-show'), 1600);
  };

  const slideUrl = (i) => `${slidesDir}/${String(i + 1).padStart(pad, '0')}.png`;

  frame.src = deckUrl + location.hash;

  // The deck boots its own <deck-stage> from blob scripts, so the element isn't
  // there the moment `load` fires — poll briefly rather than guess at a delay.
  frame.addEventListener('load', () => {
    // A slide can contain a link that navigates the iframe; without this reset
    // the bar would keep showing a stale count and drive a detached element.
    clearInterval(findTimer);
    stage = null;
    bar.hidden = true;
    let tries = 0;
    findTimer = setInterval(() => {
      let found = null;
      try {
        found = frame.contentDocument.querySelector('deck-stage');
      } catch (e) {
        clearInterval(findTimer); // cross-origin (e.g. file://) — deck still works alone
        return;
      }
      if (found && typeof found.next === 'function' && found.length > 0) {
        clearInterval(findTimer);
        attach(found);
      } else if (++tries > 50) {
        clearInterval(findTimer);
      }
    }, 200);
  });

  function attach(found) {
    stage = found;
    // Must match the zero-padding tools/export-slides.mjs used.
    pad = String(stage.length).length;
    bar.hidden = false;
    hideDeckOverlay();
    sync();
    stage.addEventListener('slidechange', sync);
    frame.contentWindow.focus();
    enableImageButtons();
  }

  // The deck's built-in prev/next overlay flashes on every slide change and then
  // fades. Ours is always available and a superset, and theirs sits bottom-centre
  // where it collides with our bar on a narrow screen ('R' still resets).
  function hideDeckOverlay() {
    try {
      const sheet = new frame.contentWindow.CSSStyleSheet();
      sheet.replaceSync('.overlay { display: none !important; }');
      const sr = stage.shadowRoot;
      sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, sheet];
    } catch (e) { /* no constructable stylesheets — harmless, both bars show */ }
  }

  // Only offer copy/download once we know the PNGs were exported for this deck.
  async function enableImageButtons() {
    let available = false;
    try {
      available = (await fetch(slideUrl(0), { method: 'HEAD' })).ok;
    } catch (e) { /* offline or missing — leave the buttons hidden */ }
    if (!available) return;
    saveBtn.hidden = false;
    // Image clipboard writes need ClipboardItem and a secure context.
    if (navigator.clipboard && window.ClipboardItem && window.isSecureContext) {
      copyBtn.hidden = false;
    }
  }

  function sync() {
    if (!stage) return;
    count.textContent = (stage.index + 1) + ' / ' + stage.length;
    // Keep the outer URL shareable/refreshable at the current slide. WebKit
    // throws past ~100 replaceState calls in 30s, which a held-down arrow key
    // reaches — the URL falling behind is not worth breaking the rest of sync().
    const hash = '#' + (stage.index + 1);
    try {
      if (location.hash !== hash) history.replaceState(null, '', hash);
    } catch (e) { /* rate-limited */ }
    railBtn.setAttribute('aria-pressed', String(!stage.hasAttribute('no-rail')));
  }

  $('prev').onclick = () => { stage && stage.prev(); };
  $('next').onclick = () => { stage && stage.next(); };

  railBtn.onclick = () => {
    if (!stage) return;
    stage.toggleAttribute('no-rail');
    sync();
  };

  // Fetch before saving so a missing image says so, rather than silently
  // downloading a 404 page under a .png name (possible if the deck was
  // re-exported with more slides than tools/export-slides.mjs last rendered).
  async function downloadSlide() {
    if (!stage) return false;
    const n = String(stage.index + 1).padStart(pad, '0');
    try {
      const r = await fetch(slideUrl(stage.index));
      if (!r.ok) throw new Error(String(r.status));
      const href = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = href;
      a.download = `${slug}-${n}.png`;
      a.click();
      // Revoking immediately can cancel the save in some browsers.
      setTimeout(() => URL.revokeObjectURL(href), 10000);
      return true;
    } catch (e) {
      flash('Slide image missing');
      return false;
    }
  }

  saveBtn.onclick = downloadSlide;

  copyBtn.onclick = async () => {
    if (!stage || copyBtn.dataset.busy) return;
    copyBtn.dataset.busy = '1';
    try {
      // Safari only keeps the user gesture alive if ClipboardItem is handed the
      // pending blob promise rather than an awaited blob.
      const item = new ClipboardItem({
        'image/png': fetch(slideUrl(stage.index)).then((r) => {
          if (!r.ok) throw new Error('missing slide image');
          return r.blob();
        }),
      });
      await navigator.clipboard.write([item]);
      flash('Copied');
    } catch (e) {
      // Clipboard writes can fail for reasons the download path handles fine
      // (permission, unfocused document), so fall back to it.
      if (await downloadSlide()) flash('Copy failed - downloaded instead');
    } finally {
      delete copyBtn.dataset.busy;
    }
  };

  // Non-video fullscreen is unsupported on iPhone; hide the button rather than
  // offer one that silently does nothing.
  if (!document.fullscreenEnabled) fullBtn.hidden = true;
  fullBtn.onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  };
  document.addEventListener('fullscreenchange', () => {
    const on = !!document.fullscreenElement;
    fullBtn.innerHTML = on ? '&#10529;' : '&#10530;';
    fullBtn.title = on ? 'Exit fullscreen' : 'Fullscreen';
  });

  // Arrow keys reach the deck directly whenever the iframe has focus; this
  // covers the case where focus is on our own controls instead.
  addEventListener('keydown', (e) => {
    if (!stage) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') stage.next();
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') stage.prev();
    else return;
    e.preventDefault();
  });

  // Vercel Web Analytics. Served automatically once Web Analytics is enabled for
  // the project; 404s harmlessly otherwise. Here rather than in each talk page
  // so future decks are covered by default.
  const insights = document.createElement('script');
  insights.defer = true;
  insights.src = '/_vercel/insights/script.js';
  document.head.appendChild(insights);
})();
