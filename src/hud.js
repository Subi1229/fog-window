// Left-center HUD block: mute-buttons row, title, subtitle, and a mount
// point for the scene switcher (populated by audio.js/scenes.js — this
// module only owns layout/typography, so those two rows share this block's
// left edge exactly and sit close to the title instead of using separately
// -positioned fixed elements that could drift apart.

import { TITLE_FONT, BODY_FONT } from './fonts.js'

const DEFAULT_SUBTITLE = 'Breathe to draw fog'

export function createHudTitleBlock() {
  const root = document.getElementById('app')
  if (!root) return null

  const block = document.createElement('div')
  block.className = 'fixed left-6 top-[42%] z-10 max-w-lg -translate-y-1/2 select-none sm:left-10 md:left-14'
  // Breathing room above the mute-buttons row, inside the block's own box —
  // this block is vertically centered (-translate-y-1/2), so it's the row's
  // distance from its own container top that reads as cramped, not literal
  // screen-top distance.
  block.style.paddingTop = '20px'

  const musicMount = document.createElement('div')
  musicMount.className = 'flex items-center gap-3'
  musicMount.style.marginBottom = '24px'

  const title = document.createElement('h1')
  title.textContent = 'This window is bewitched'
  title.style.fontFamily = TITLE_FONT
  title.className =
    'text-5xl italic leading-[0.85] font-bold text-white/90 drop-shadow-[0_2px_18px_rgba(0,0,0,0.55)] sm:text-6xl md:text-7xl'
  // A tight leading like this can clip the script font's tall ascenders on
  // its first line — a little breathing room above compensates.
  title.style.paddingTop = '10px'

  const subtitle = document.createElement('p')
  subtitle.textContent = DEFAULT_SUBTITLE
  // The Seasons, not TITLE_FONT (New Icon Script) — pairing the subtitle
  // with the same ornate script as the title read as visual clash/overlap.
  subtitle.style.fontFamily = BODY_FONT
  subtitle.className = 'text-xl font-normal tracking-wide text-white/60 sm:text-2xl'
  // Inline, not mt-6: styles.css's `* { margin: 0 }` reset is an unlayered
  // Vite-injected <style> tag, while Tailwind's CDN engine wraps its
  // generated utility classes (including mt-*/mb-*) in `@layer utilities` —
  // unlayered rules always beat layered ones regardless of specificity, so
  // a margin-top utility class here would silently lose to the reset (same
  // issue diagnosed for padding on the HUD buttons/panel).
  subtitle.style.marginTop = '10px'

  const switcherMount = document.createElement('div')
  switcherMount.style.marginTop = '32px'

  block.appendChild(musicMount)
  block.appendChild(title)
  block.appendChild(subtitle)
  block.appendChild(switcherMount)
  root.appendChild(block)

  return {
    musicMount,
    switcherMount,
    setSubtitle(text) {
      subtitle.textContent = text ?? DEFAULT_SUBTITLE
    },
  }
}

/**
 * Small creator-credit signature, bottom-left. Appended once to #app (never
 * touched by any scene's own start()/stop()), so it stays fixed in place
 * across every scene switch without needing any per-scene wiring.
 */
export function createCreditLine() {
  const root = document.getElementById('app')
  if (!root) return

  const credit = document.createElement('div')
  credit.textContent = 'created by ~ Shivani Sharma'
  // BODY_FONT (Marginal) — the same font/fallback stack already used for
  // the subtitle, HUD buttons, scene switcher, and instructions panel.
  credit.style.fontFamily = BODY_FONT
  // left-6 sm:left-10 md:left-14 — the exact same left offsets as the title
  // block above (see `block.className`), so this lines up with the title's
  // left edge rather than a separately eyeballed value.
  credit.className = 'fixed bottom-6 left-6 z-10 select-none text-xs tracking-wide text-white/85 sm:left-10 md:left-14'
  // Brighter + higher-opacity text alone isn't reliable against the busy
  // painted scene art (mermaid/rain/snow backgrounds) — a soft dark shadow,
  // same technique as the title's drop-shadow just tighter/lighter for this
  // much smaller text, keeps it legible against light AND dark backgrounds.
  credit.style.textShadow = '0 1px 4px rgba(0, 0, 0, 0.6)'
  root.appendChild(credit)
}
