import { ICON_INSTRUCTIONS } from './icons.js'
import { BODY_FONT } from './fonts.js'

// Night has no fog canvas (mouth-open there spawns bubbles instead — see
// app.js/nightClearSky.js), so its breathing line reads differently from
// the other two fog-based scenes. Keeping this as one static aside rather
// than a fully scene-aware panel per the "reasonably easy, otherwise
// general is fine" instruction.
const STEPS = [
  { title: 'Draw', body: 'Hold Shift and use your index finger in front of the camera to draw on the fogged glass.' },
  { title: 'Clean', body: 'Hold Ctrl and move an open hand to wipe away fog like a duster.' },
  { title: 'Clear', body: 'Press Spacebar to instantly clear all fog.' },
  { title: 'Breathe', body: 'Open your mouth in front of the camera to breathe and create fog.' },
]

let panelEl = null
let overlayEl = null

function openPanel() {
  overlayEl.style.display = 'flex'
}

function closePanel() {
  overlayEl.style.display = 'none'
}

function buildButton() {
  const button = document.createElement('button')
  button.type = 'button'
  // Anchored independently to top-center via its own fixed positioning —
  // must never be nested inside or positioned relative to the preview box
  // (faceTracking.js), so toggling the preview's visibility can't move it.
  button.className =
    'fixed top-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 cursor-pointer select-none rounded-full border-0 bg-black/30 text-xs tracking-wide text-white/70 backdrop-blur-sm transition-colors hover:bg-black/45 hover:text-white'
  button.style.fontFamily = BODY_FONT
  // Inline, not px-4/py-2.5: those Tailwind utility classes live inside
  // Tailwind's `@layer utilities` (CDN engine), while styles.css's
  // `* { padding: 0 }` reset is an unlayered Vite-injected <style> tag —
  // unlayered rules always beat layered ones regardless of specificity, so
  // the reset was silently winning. Inline style is outside any layer.
  button.style.padding = '10px 16px'
  button.addEventListener('click', openPanel)

  const icon = document.createElement('span')
  icon.innerHTML = ICON_INSTRUCTIONS
  icon.setAttribute('aria-hidden', 'true')

  const label = document.createElement('span')
  label.textContent = 'Instructions'

  button.appendChild(icon)
  button.appendChild(label)
  return button
}

function buildStepRow({ title, body }) {
  const row = document.createElement('div')
  row.className = 'flex flex-col gap-1'

  // Bullet + heading share one flex row with items-center, so the dot is
  // vertically centered against the heading's own line — not against the
  // whole (heading + body) block, which is what put it too high before.
  const headerRow = document.createElement('div')
  headerRow.className = 'flex items-center gap-3'

  const bullet = document.createElement('div')
  bullet.className = 'h-1.5 w-1.5 shrink-0 rounded-full bg-white/40'

  const stepTitle = document.createElement('p')
  stepTitle.textContent = title
  stepTitle.className = 'text-sm font-medium tracking-wide text-white/90'
  stepTitle.style.fontFamily = BODY_FONT

  headerRow.appendChild(bullet)
  headerRow.appendChild(stepTitle)

  const stepBody = document.createElement('p')
  stepBody.textContent = body
  stepBody.className = 'text-sm leading-relaxed text-white/60'
  stepBody.style.fontFamily = BODY_FONT
  // Indented to align with the heading TEXT (not the bullet): bullet width
  // (h-1.5/w-1.5 = 6px) + the header row's gap-3 (12px) = 18px. Inline, not
  // a pl-* class, since padding-left is caught by the same unlayered
  // `* { padding: 0 }` reset that beats Tailwind's layered utilities.
  stepBody.style.paddingLeft = '18px'

  row.appendChild(headerRow)
  row.appendChild(stepBody)
  return row
}

function buildPanel() {
  overlayEl = document.createElement('div')
  overlayEl.className = 'fixed inset-0 z-40 flex items-center justify-center bg-black/40 backdrop-blur-sm'
  overlayEl.style.display = 'none'
  overlayEl.addEventListener('click', (event) => {
    if (event.target === overlayEl) closePanel()
  })

  panelEl = document.createElement('div')
  // flex flex-col + gap-6 (not a margin-top on each child) so the heading →
  // list → note spacing comes from `gap`, a property styles.css's reset
  // never touches — sidesteps the margin/padding cascade-layer bug entirely
  // instead of needing another inline-style workaround per element.
  panelEl.className =
    'relative mx-4 flex w-full max-w-md flex-col gap-6 rounded-2xl border border-white/10 bg-black/70 text-white shadow-2xl backdrop-blur-xl'
  // Inline, not p-8: same unlayered-reset-beats-layered-utility issue as the
  // buttons above (see buildButton) — styles.css's `* { padding: 0 }` was
  // silently winning over Tailwind's layered `.p-8`.
  panelEl.style.padding = '28px'
  panelEl.addEventListener('click', (event) => event.stopPropagation())

  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.textContent = '×'
  closeButton.setAttribute('aria-label', 'Close instructions')
  closeButton.className =
    'absolute top-3 right-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-xl leading-none text-white/50 transition-colors hover:bg-white/10 hover:text-white'
  closeButton.addEventListener('click', closePanel)

  const heading = document.createElement('h2')
  heading.textContent = 'How to use this window'
  heading.className = 'text-lg font-medium tracking-wide text-white'
  heading.style.fontFamily = BODY_FONT

  const list = document.createElement('div')
  list.className = 'flex flex-col gap-4'
  STEPS.forEach((step) => list.appendChild(buildStepRow(step)))

  const note = document.createElement('p')
  note.textContent = 'In the Night scene, breathing summons rising bubbles instead of fog.'
  note.className = 'text-xs tracking-wide text-white/40'
  note.style.fontFamily = BODY_FONT

  panelEl.appendChild(closeButton)
  panelEl.appendChild(heading)
  panelEl.appendChild(list)
  panelEl.appendChild(note)
  overlayEl.appendChild(panelEl)

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && overlayEl.style.display !== 'none') closePanel()
  })

  return overlayEl
}

export function initInstructions() {
  const root = document.getElementById('app')
  if (!root) return

  root.appendChild(buildButton())
  root.appendChild(buildPanel())
}
