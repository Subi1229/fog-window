import { drawImageCover, loadImage } from '../imageCover.js'
import { drawRefractedFill } from '../droplet.js'

const STAR_COUNT = 150

// Bubble mechanic — Night scene's replacement for fog. Mouth-open spawns
// bubbles at the live mouth position instead of growing fog (see
// startNightBubbles/stopNightBubbles below, wired from app.js); fog itself
// is structurally disabled for this scene via fog.js's FOG_DISABLED_SCENE_INDEX.
//
// Module-level (not per-scene-instance) state is fine here: scenes.js
// creates exactly one Night scene instance for the lifetime of the app, the
// same pattern audio.js/fog.js already use for their own singleton state.
const BUBBLE_POP_SOUND_SRC = '/assets/audio/sfx/bubble-pop.mp3'

const BUBBLE_SPAWN_INTERVAL_MS = 220 // roughly 4-5 bubbles/sec while breathing continues

// Overall bigger scale than before, and MID now dominates (few small, many
// mid, few big) — inverted from the earlier "mostly small" distribution.
const BUBBLE_SIZE_TIERS = [
  { range: [10, 19], weight: 0.15 }, // small
  { range: [22, 42], weight: 0.65 }, // mid — dominant
  { range: [44, 85], weight: 0.2 }, // big — up to a meaningful chunk of the screen
]

const BUBBLE_RISE_SPEED_RANGE = [28, 55] // px/sec upward
const BUBBLE_WOBBLE_AMP_RANGE = [6, 18] // px, side-to-side
const BUBBLE_WOBBLE_FREQ_RANGE = [0.6, 1.5]
const BUBBLE_MAX_LIFETIME_MS = 7000 // pops on its own if never clicked, so they don't pile up forever
const BUBBLE_POP_DURATION_MS = 260

// Splatter specks are intentionally FIXED, not derived from the popping
// bubble's own radius at all — a small and a large bubble must produce an
// identical-looking pop. Thin, delicate water specks, not a scaled-up blob.
const POP_SPECK_COUNT = 6
const POP_SPREAD_START = 5 // px, scatter distance at pop start
const POP_SPREAD_GROWTH = 15 // px, additional scatter distance by pop end
const POP_SPECK_RADIUS = 1 // px, fixed speck size at pop start, shrinking to 0
const POP_UPWARD_FLICK = 5 // px, fixed upward drift by pop end

// Real-soap-bubble look: near-transparent dark center (background dimmed,
// not tinted/flattened), a thin SOFT bright rim (blurred, not a crisp drawn
// border), and one continuous, heavily-blurred iridescent sheen (asymmetric
// bands, not a uniform rainbow ring) — see drawBubble/drawIridescentSheen
// below.
const BUBBLE_CENTER_DARKEN_ALPHA = 0.05 // was 0.17 — that dark tint was a leftover from before refraction existed (when the center needed its own darkness to read as glassy); now the refracted content itself does that job, so this is cut way down to just a whisper of depth, not a muddying overlay
// Rim softened considerably from the first pass, which read as a hard
// graphic circle: lower alpha, thinner base stroke, plus a blur filter
// applied specifically to the rim stroke (see drawBubble) so it falls off
// gently rather than being a crisp line.
const BUBBLE_RIM_ALPHA = 0.58 // was 0.42 (0.4 -> 0.48 -> 0.36 -> 0.42 -> here) — the 0.09 blur factor made overlapping bubbles' edges indistinguishable; this + the reduced blur below is the middle point between the original hard/thick rim and that overly-soft version

// Refracted background sample behind each bubble — same technique as the
// Rainy scene's water droplets (drawRefractedFill in droplet.js): a
// slightly magnified, offset read of the canvas's own already-drawn content
// (background/stars, painted earlier this same frame — see draw() below),
// giving the center a subtle lens/bulge distortion instead of a flat dimmed
// copy of the background. Kept subtle (small scale-up, small offset) so it
// reads as glass, not a fisheye warp.
const BUBBLE_REFRACTION_SAMPLE_SCALE = 1.15
const BUBBLE_REFRACTION_OFFSET_X = 3
const BUBBLE_REFRACTION_OFFSET_Y = 4
const BUBBLE_RIM_WIDTH_FACTOR = 0.02 // relative to radius — was 0.018 (and 0.014 originally); a touch thicker so the stroke has more to work with at the reduced blur below
const BUBBLE_RIM_BLUR_FACTOR = 0.065 // was 0.09 (and 0.05 originally) — 0.09 blurred overlapping bubbles' rims into each other; this sits between the two, softer than the original crisp line but defined enough to tell bubbles apart at a glance
const BUBBLE_SPARKLE_COUNT_RANGE = [2, 4]
// Sparkles are soft blurred glints now, not solid dots — see
// drawBubbleSparkles. Lower alpha and a blur filter replace the old flat
// fully-opaque fillStyle circles.
const BUBBLE_SPARKLE_ALPHA = 0.92 // was 0.85 (0.34 -> 0.45 -> 0.75 -> 0.85 -> here) — small further bump for a touch more presence; blur/falloff quality (BUBBLE_SPARKLE_BLUR_FACTOR below) intentionally left untouched
const BUBBLE_SPARKLE_BLUR_FACTOR = 0.55 // was 0.9 — still a soft blurred edge (well above the rim's 0.09), just not so heavy it dilutes the core into invisibility
// Elongation: 1 = perfectly round, <1 = squashed into a soft streak along
// the bubble's local curve (tangent to its radius at that point) — real
// specular highlights on curved glass often read as small streaks/teardrops
// rather than uniform dots. Not every sparkle stretches (see generateSparkles'
// `Math.random() < 0.5` roll), so a bubble shows a mix of both, "in places."
const BUBBLE_SPARKLE_STRETCH_RANGE = [0.35, 0.7]
// Per-sparkle brightness variance so not every highlight on the same bubble
// reads equally intense — multiplies BUBBLE_SPARKLE_ALPHA per sparkle.
const BUBBLE_SPARKLE_INTENSITY_RANGE = [0.75, 1] // was [0.55, 1] — raised the floor so even the dimmest sparkle on a bubble still reads clearly, not just the brightest one

// Loose cap on concurrent bubbles — secondary to the rendering softness
// fixes above, but heavy overlap/stacking was part of what read as
// cluttered in testing. Spawn RATE/interval is unchanged; once this many
// are alive, new spawns are simply skipped until some pop/expire.
const BUBBLE_MAX_CONCURRENT = 18

// A handful of iridescent tones to draw from, swept together into one
// continuous conic-gradient band (see drawIridescentSheen) rather than
// stamped as separate patches — a bubble's paletteStart just rotates which
// color lands at which point in the sweep. Alphas trimmed down from the
// original patch version (was 0.28-0.34) so the sheen reads as a delicate
// overlay, with refraction/glass transparency staying the dominant read.
const BUBBLE_IRIDESCENT_COLORS = [
  'rgba(110, 170, 255, 0.24)', // blue
  'rgba(170, 130, 255, 0.22)', // purple
  'rgba(255, 140, 200, 0.2)', // pink
  'rgba(130, 255, 210, 0.18)', // teal/green
]

// Conic-gradient sweep replacing the old separate-blob patches — see
// drawIridescentSheen. Blur is what turns discrete color stops into a
// genuinely continuous, seamless blend (a conic gradient alone still has a
// crisp edge at each stop; the blur is what "melts" those edges together).
const BUBBLE_IRIDESCENCE_BLUR_FACTOR = 0.16 // relative to bubble radius — a heavier blur than the rim/sparkles use, deliberately, since blending IS the effect here
// The sheen fades in from this fraction of the radius outward (nothing at
// dead-center) so it reads as being on the glass surface/rim, not smeared
// across the whole interior.
const BUBBLE_IRIDESCENCE_MASK_INNER_FRAC = 0.35

let bubbles = []
let nextBubbleId = 0
let isSpawningBubbles = false
let getBubbleOrigin = null
let lastBubbleSpawnAt = 0
let bubbleSceneActive = false // gates click-to-pop hit-testing to only when this scene is the one on screen

function pickBubbleRadius() {
  const roll = Math.random()
  let cumulative = 0
  for (const tier of BUBBLE_SIZE_TIERS) {
    cumulative += tier.weight
    if (roll < cumulative) {
      const [min, max] = tier.range
      return min + Math.random() * (max - min)
    }
  }
  const [min, max] = BUBBLE_SIZE_TIERS[0].range
  return min + Math.random() * (max - min)
}

// Sparkle positions/sizes are generated once at spawn and stored on the
// bubble (not re-randomized per frame, which would just read as static
// noise/flicker) — small bright specks scattered near the rim, sparse.
// `stretch`/`streaky` and `intensity` give each one its own soft-streak
// shape and brightness rather than every sparkle being an identical round
// dot (see drawBubbleSparkles).
function generateSparkles() {
  const count = Math.round(BUBBLE_SPARKLE_COUNT_RANGE[0] + Math.random() * (BUBBLE_SPARKLE_COUNT_RANGE[1] - BUBBLE_SPARKLE_COUNT_RANGE[0]))
  return Array.from({ length: count }, () => ({
    angle: Math.random() * Math.PI * 2,
    distFrac: 0.78 + Math.random() * 0.18, // near the rim, not the center
    sizeFrac: 0.025 + Math.random() * 0.035, // smaller than before (was 0.035-0.085)
    streaky: Math.random() < 0.5, // only some sparkles elongate — "in places," not uniformly
    stretch: BUBBLE_SPARKLE_STRETCH_RANGE[0] + Math.random() * (BUBBLE_SPARKLE_STRETCH_RANGE[1] - BUBBLE_SPARKLE_STRETCH_RANGE[0]),
    intensity: BUBBLE_SPARKLE_INTENSITY_RANGE[0] + Math.random() * (BUBBLE_SPARKLE_INTENSITY_RANGE[1] - BUBBLE_SPARKLE_INTENSITY_RANGE[0]),
  }))
}

function spawnBubble(x, y) {
  bubbles.push({
    id: nextBubbleId++,
    x,
    baseX: x,
    y,
    radius: pickBubbleRadius(),
    vy: BUBBLE_RISE_SPEED_RANGE[0] + Math.random() * (BUBBLE_RISE_SPEED_RANGE[1] - BUBBLE_RISE_SPEED_RANGE[0]),
    wobbleAmp: BUBBLE_WOBBLE_AMP_RANGE[0] + Math.random() * (BUBBLE_WOBBLE_AMP_RANGE[1] - BUBBLE_WOBBLE_AMP_RANGE[0]),
    wobbleFreq: BUBBLE_WOBBLE_FREQ_RANGE[0] + Math.random() * (BUBBLE_WOBBLE_FREQ_RANGE[1] - BUBBLE_WOBBLE_FREQ_RANGE[0]),
    wobblePhase: Math.random() * Math.PI * 2,
    wobbleT: 0,
    ageMs: 0,
    popping: false,
    popElapsedMs: 0,
    // Per-bubble visual variety, generated once so it stays fixed for this
    // bubble's whole life rather than shifting/flickering frame to frame.
    colorRotation: Math.random() * Math.PI * 2,
    paletteStart: Math.floor(Math.random() * BUBBLE_IRIDESCENT_COLORS.length),
    sparkles: generateSparkles(),
  })
}

/** Starts spawning bubbles at the live mouth position while breathing continues. `getOrigin`, called each spawn tick, should return `{x, y}` in canvas CSS-pixel coordinates or null/undefined for a tick with no live position (that tick is just skipped — no fallback drift needed here, unlike fog's B-key case). */
export function startNightBubbles(getOrigin) {
  isSpawningBubbles = true
  getBubbleOrigin = getOrigin || null
}

export function stopNightBubbles() {
  isSpawningBubbles = false
  getBubbleOrigin = null
}

function playBubblePopSound() {
  // A fresh Audio() per pop rather than one reused/rewound element — pops
  // can overlap (multiple quick taps), and reusing a single element would
  // cut off an in-progress pop sound's tail each time. This is a one-shot
  // SFX channel, structurally separate from the Track 1/Track 2 ambient
  // system in audio.js (which intentionally reuses single elements because
  // those are long-running loops, not overlapping one-shots).
  try {
    const sfx = new Audio(BUBBLE_POP_SOUND_SRC)
    sfx.volume = 0.5
    const playPromise = sfx.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // Missing asset or blocked before any gesture — harmless, the pop's
        // visual splatter still reads fine on its own.
      })
    }
  } catch {
    // new Audio() itself can't really throw in practice, but guard anyway
    // rather than let a pop's sound attempt ever break the pop itself.
  }
}

/** Hit-tests bubbles at (x, y) in canvas CSS-pixel coordinates and pops the topmost match, if any. Already-popping bubbles are skipped so a bubble can't be "popped" twice. */
function tryPopBubbleAt(x, y) {
  for (let i = bubbles.length - 1; i >= 0; i--) {
    const b = bubbles[i]
    if (b.popping) continue
    const dist = Math.hypot(b.x - x, b.y - y)
    if (dist <= b.radius) {
      b.popping = true
      b.popElapsedMs = 0
      playBubblePopSound()
      return true
    }
  }
  return false
}

function handleBubblePointerDown(event) {
  if (!bubbleSceneActive) return
  tryPopBubbleAt(event.clientX, event.clientY)
}

// Registered once at module load (this module's scene is created exactly
// once for the app's lifetime) — gated by bubbleSceneActive so it's a no-op
// whenever the Night scene isn't the one currently showing. This listens on
// `window` rather than the scene's own canvas because the fog canvas (a
// separate DOM layer, z-[5]) sits above this scene's z-0 canvas — listening
// on window means this still fires via normal event bubbling regardless of
// which layer the pointerdown actually landed on.
window.addEventListener('pointerdown', handleBubblePointerDown)

// Real art replacing any remaining procedural background, same pattern as
// the Rainy/Snowy scenes: the foreground is a stained-glass-bordered
// window-frame painting with a transparent glass cutout — rendered as a
// separate full-bleed <img> ABOVE this scene's own canvas (a different DOM
// layer entirely, not something the canvas can draw above), with
// pointer-events disabled so mouse/touch input keeps reaching whatever
// hit-testing sits beneath it untouched.
// NOTE: the brief referenced "background.jpg", but the actual asset that
// exists in the project is background.png — using the real file (same
// situation as the Rainy/Snowy scenes' backgrounds).
const BACKGROUND_SRC = '/assets/scenes/night/background.png'
const FOREGROUND_SRC = '/assets/scenes/night/foreground.png'

// Faint dark/moody cast over the glass — same restrained-opacity approach
// as the Rainy scene's cool tint and the Snowy scene's frost tint. Drawn
// directly onto this scene's own canvas, positioned AFTER the background/
// stars but BEFORE bubbles (see draw() below) — same lesson as the
// earlier Rainy-scene fog-visibility bug: this must only dim the background
// content, never whatever's meant to render on top of it (bubbles here).
const NIGHT_TINT_COLOR = 'rgba(0, 0, 0, 0.12)'

// Fallback shown until (or if) the background image fails to load, so
// there's never a blank/black frame — same gradient this scene used before.
function drawFallbackBackground(ctx, width, height) {
  const gradient = ctx.createLinearGradient(0, 0, 0, height)
  gradient.addColorStop(0, '#02040c')
  gradient.addColorStop(1, '#0b1330')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
}

function createForegroundElement() {
  const root = document.getElementById('app')
  if (!root) return null

  const img = document.createElement('img')
  img.alt = ''
  img.src = FOREGROUND_SRC
  // z-[8] sits above this scene's own canvas (z-0) but below the UI overlay
  // buttons/switcher (z-10), matching the required top-most visual layer
  // while still leaving controls reachable. pointer-events-none means
  // mouse/touch clicks/taps keep reaching whatever hit-testing runs on the
  // layers beneath it (e.g. bubble popping) exactly as before.
  img.className = 'fixed inset-0 z-[8] h-screen w-screen object-cover pointer-events-none'
  img.classList.add('hidden')
  root.appendChild(img)
  return img
}

export function createNightClearSkyScene(canvas) {
  const ctx = canvas.getContext('2d')
  let animationId = null
  let stars = []
  let width = 0
  let height = 0
  let lastTime = 0

  // Reused scratch canvas for drawIridescentSheen's isolated compositing —
  // same reused-canvas-instead-of-per-call-allocation pattern droplet.js's
  // getScratchCanvas uses, for the same reason (avoid per-frame GC pressure
  // with up to BUBBLE_MAX_CONCURRENT bubbles drawn every frame).
  let sheenScratchCanvas = null
  let sheenScratchCtx = null
  function getSheenScratch(w, h) {
    if (!sheenScratchCanvas) {
      sheenScratchCanvas = document.createElement('canvas')
      sheenScratchCtx = sheenScratchCanvas.getContext('2d')
    }
    if (sheenScratchCanvas.width !== w || sheenScratchCanvas.height !== h) {
      sheenScratchCanvas.width = w
      sheenScratchCanvas.height = h
    } else {
      sheenScratchCtx.clearRect(0, 0, w, h)
    }
    return { canvas: sheenScratchCanvas, ctx: sheenScratchCtx }
  }

  let backgroundImage = null
  let backgroundLoaded = false
  const foregroundEl = createForegroundElement()

  // Preload once at scene creation (not on every start()) so switching back
  // into this scene never shows a flash of missing/fallback art.
  loadImage(BACKGROUND_SRC)
    .then((img) => {
      backgroundImage = img
      backgroundLoaded = true
    })
    .catch((error) => {
      console.warn('[nightClearSky]', error.message)
    })

  function initStars() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    stars = Array.from({ length: STAR_COUNT }, () => ({
      x: Math.random() * width,
      y: Math.random() * height * 0.9,
      radius: 0.6 + Math.random() * 1.4,
      baseOpacity: 0.4 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      speed: 0.5 + Math.random() * 1.2,
    }))
  }

  function drawBackground() {
    if (backgroundLoaded) {
      drawImageCover(ctx, backgroundImage, width, height)
    } else {
      drawFallbackBackground(ctx, width, height)
    }
  }

  function drawGlassTint() {
    ctx.fillStyle = NIGHT_TINT_COLOR
    ctx.fillRect(0, 0, width, height)
  }

  // Spawns new bubbles at the live mouth position (if breathing) and
  // advances existing ones — rise, wobble, age-out, and pop-animation
  // progress. Runs as part of this scene's own draw() loop (not a separate
  // RAF loop) since draw() already runs every frame the scene is active.
  function updateBubbles(time, dt) {
    if (isSpawningBubbles && bubbles.length < BUBBLE_MAX_CONCURRENT && time - lastBubbleSpawnAt >= BUBBLE_SPAWN_INTERVAL_MS) {
      lastBubbleSpawnAt = time
      const origin = getBubbleOrigin && getBubbleOrigin()
      if (origin) spawnBubble(origin.x, origin.y)
    }

    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i]

      if (b.popping) {
        b.popElapsedMs += dt * 1000
        if (b.popElapsedMs >= BUBBLE_POP_DURATION_MS) bubbles.splice(i, 1)
        continue
      }

      b.ageMs += dt * 1000
      b.wobbleT += dt
      b.y -= b.vy * dt
      b.x = b.baseX + Math.sin(b.wobbleT * b.wobbleFreq + b.wobblePhase) * b.wobbleAmp

      // Pops on its own once it drifts off the top of the glass, or after
      // its max lifetime — so bubbles never pile up indefinitely if never
      // clicked.
      if (b.y + b.radius < 0 || b.ageMs >= BUBBLE_MAX_LIFETIME_MS) {
        bubbles.splice(i, 1)
      }
    }
  }

  // Color stops for the single conic-gradient sweep below (offsets are
  // fractions of a full turn, 0-1, same as createConicGradient expects).
  // Two concentrated bands (not an even rainbow ring) separated by fully
  // transparent gaps — the SAME asymmetric "concentrated in some areas, not
  // others" spirit the old separate patches had (their arc widths: ~0.55π
  // and ~0.4π out of 2π ≈ 0.28 and 0.2 of a full turn — these bands are
  // sized to match), just expressed as one gradient whose stops blend
  // continuously into each other and into transparency, instead of several
  // independently-composited blobs with their own hard-ish edges. An
  // occasional third small band (same `paletteStart % 2 === 0` condition
  // the old code used for its "occasional smaller third patch") adds a bit
  // more variety without breaking the two-bands-by-default look.
  function buildIridescenceStops(b) {
    const colors = BUBBLE_IRIDESCENT_COLORS
    const c = (i) => colors[(b.paletteStart + i) % colors.length]
    const stops = [
      [0, 'rgba(0, 0, 0, 0)'],
      [0.05, c(0)],
      [0.22, c(1)],
      [0.3, 'rgba(0, 0, 0, 0)'],
      [0.55, c(2)],
      [0.68, c(3)],
      [0.78, 'rgba(0, 0, 0, 0)'],
    ]
    if (b.paletteStart % 2 === 0) {
      stops.push([0.85, c(1)], [0.92, 'rgba(0, 0, 0, 0)'])
    }
    stops.push([1, 'rgba(0, 0, 0, 0)'])
    return stops
  }

  // One continuous conic-gradient sweep around the bubble, heavily blurred
  // so adjacent stops melt into each other rather than reading as separate
  // colored shapes — real soap-film iridescence shifts continuously through
  // hues, it doesn't jump between isolated patches. Masked (destination-in)
  // to fade in from BUBBLE_IRIDESCENCE_MASK_INNER_FRAC outward so it sits
  // on the glass surface near the rim, not smeared across the center.
  //
  // Built on a separate transparent scratch canvas, THEN blended onto the
  // real destCtx with a normal source-over draw — same reason droplet.js's
  // drawWetTrail does this (see its comment): destCtx here is the real,
  // already-painted scene canvas (refracted fill + dark tint already drawn
  // this same call, by drawBubble, right before this runs). Applying
  // destination-in DIRECTLY on destCtx doesn't just mask the conic gradient
  // we just drew — it erases whatever was ALREADY on the canvas at every
  // pixel the mask's alpha is low, i.e. it wiped the center's refracted
  // content down to fully transparent, revealing the page's default white
  // background behind the canvas. Compositing on an isolated scratch buffer
  // first (nothing on it but this gradient) makes destination-in safe to
  // use for the fade, since there's nothing else there to accidentally erase.
  function drawIridescentSheen(b) {
    const w = Math.max(1, Math.ceil(b.radius * 2))
    const h = w
    const { canvas: scratch, ctx: scratchCtx } = getSheenScratch(w, h)
    const cx = b.radius
    const cy = b.radius

    scratchCtx.save()
    scratchCtx.filter = `blur(${Math.max(1.5, b.radius * BUBBLE_IRIDESCENCE_BLUR_FACTOR)}px)`

    const sweep = scratchCtx.createConicGradient(b.colorRotation, cx, cy)
    for (const [offset, color] of buildIridescenceStops(b)) sweep.addColorStop(offset, color)
    scratchCtx.fillStyle = sweep
    scratchCtx.fillRect(0, 0, w, h)

    const mask = scratchCtx.createRadialGradient(cx, cy, b.radius * BUBBLE_IRIDESCENCE_MASK_INNER_FRAC, cx, cy, b.radius)
    mask.addColorStop(0, 'rgba(255, 255, 255, 0)')
    mask.addColorStop(1, 'rgba(255, 255, 255, 1)')
    scratchCtx.globalCompositeOperation = 'destination-in'
    scratchCtx.fillStyle = mask
    scratchCtx.fillRect(0, 0, w, h)
    scratchCtx.restore()

    ctx.save()
    ctx.beginPath()
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(scratch, b.x - cx, b.y - cy)
    ctx.restore()
  }

  // Soft blurred glints, not sharp fully-opaque dots — a radial gradient
  // fading to transparent (rather than a flat-fill circle) plus a heavier
  // blur filter on top of that, so each one reads as a soft out-of-focus
  // highlight rather than a graphic sticker. Streaky sparkles are squashed
  // (via ctx.scale, before drawing a plain circular gradient) into a soft
  // elongated glint oriented TANGENT to the bubble's curve at that point
  // (angle + 90°) — like a small crescent of reflected light following the
  // glass surface, not a dot sitting on top of it. Non-streaky ones stay
  // round. Per-sparkle `intensity` keeps them from all reading equally bright.
  function drawBubbleSparkles(b) {
    ctx.save()
    for (const s of b.sparkles) {
      const angle = b.colorRotation + s.angle
      const sx = b.x + Math.cos(angle) * b.radius * s.distFrac
      const sy = b.y + Math.sin(angle) * b.radius * s.distFrac
      const sr = Math.max(0.5, b.radius * s.sizeFrac)
      const alpha = BUBBLE_SPARKLE_ALPHA * s.intensity

      ctx.save()
      ctx.translate(sx, sy)
      if (s.streaky) {
        ctx.rotate(angle + Math.PI / 2)
        ctx.scale(1, s.stretch)
      }
      ctx.filter = `blur(${Math.max(0.4, sr * BUBBLE_SPARKLE_BLUR_FACTOR)}px)`
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, sr)
      gradient.addColorStop(0, `rgba(255, 255, 255, ${alpha})`)
      gradient.addColorStop(1, 'rgba(255, 255, 255, 0)')
      ctx.fillStyle = gradient
      ctx.beginPath()
      ctx.arc(0, 0, sr, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }
    ctx.restore()
  }

  // Real-soap-bubble look: a refracted (magnified/offset) sample of
  // whatever's actually behind the bubble — this scene's own canvas already
  // has background/stars drawn onto it earlier this same frame, same trick
  // the Rainy scene's water droplets use — dimmed toward transparent, one
  // continuous asymmetric iridescent sheen near the rim (not a full even
  // ring), a thin crisp bright rim, and a few sparse sparkle specks near
  // the edge.
  function drawBubble(b) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2)
    ctx.clip()

    // Refracted background fill FIRST, so the center reads as a real lensed
    // view through glass rather than a flat dimmed copy — everything below
    // (dark tint, edge shade, iridescence, sparkles, rim) layers on top of
    // it exactly as it did on top of the flat fill before.
    drawRefractedFill(
      ctx,
      canvas,
      b.x,
      b.y,
      b.radius,
      b.radius,
      BUBBLE_REFRACTION_SAMPLE_SCALE,
      BUBBLE_REFRACTION_OFFSET_X,
      BUBBLE_REFRACTION_OFFSET_Y,
    )

    // Mostly transparent/dark center, slightly denser toward the edge (soap
    // film is thinner/clearer at the center, denser near the rim).
    ctx.fillStyle = `rgba(8, 12, 22, ${BUBBLE_CENTER_DARKEN_ALPHA})`
    ctx.fillRect(b.x - b.radius, b.y - b.radius, b.radius * 2, b.radius * 2)
    const edgeShade = ctx.createRadialGradient(b.x, b.y, b.radius * 0.4, b.x, b.y, b.radius)
    edgeShade.addColorStop(0, 'rgba(0, 0, 0, 0)')
    edgeShade.addColorStop(1, 'rgba(0, 0, 0, 0.08)') // was 0.13 — same black-tint cutback as BUBBLE_CENTER_DARKEN_ALPHA, kept just enough for a hint of edge depth
    ctx.fillStyle = edgeShade
    ctx.fillRect(b.x - b.radius, b.y - b.radius, b.radius * 2, b.radius * 2)

    // One continuous, heavily-blurred conic-gradient sweep — asymmetric
    // bands (not an even rainbow ring), but blended seamlessly instead of
    // stamped as separate patches. See drawIridescentSheen/buildIridescenceStops.
    drawIridescentSheen(b)

    drawBubbleSparkles(b)

    ctx.restore()

    // Thin, soft, blurred bright rim — NOT a crisp drawn border. A blur
    // filter on the stroke is what gives it a gentle falloff instead of a
    // hard vector-looking line; the underlying stroke itself stays thin
    // (BUBBLE_RIM_WIDTH_FACTOR) so the blur reads as softness at the edge
    // rather than a thick glowing band.
    //
    // ASYMMETRIC falloff: clipping to the bubble's own true circle (b.radius,
    // not the stroke's slightly-inset centerline) BEFORE stroking means any
    // blur that would have bled OUTWARD past that boundary gets cut off
    // cleanly right there — a crisp silhouette against the background. Blur
    // spreading INWARD, toward the interior, is inside the clip region and
    // stays exactly as soft as before, completely unaffected. One clip call;
    // BUBBLE_RIM_ALPHA/WIDTH_FACTOR/BLUR_FACTOR themselves are untouched.
    ctx.save()
    ctx.beginPath()
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2)
    ctx.clip()
    ctx.filter = `blur(${Math.max(0.4, b.radius * BUBBLE_RIM_BLUR_FACTOR)}px)`
    ctx.strokeStyle = `rgba(255, 255, 255, ${BUBBLE_RIM_ALPHA})`
    ctx.lineWidth = Math.max(0.6, b.radius * BUBBLE_RIM_WIDTH_FACTOR)
    ctx.beginPath()
    ctx.arc(b.x, b.y, b.radius - ctx.lineWidth / 2, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }

  // Small water-splatter burst — a handful of droplet-like specks flying
  // outward and fading, over BUBBLE_POP_DURATION_MS.
  function drawBubblePop(b) {
    const t = Math.min(1, b.popElapsedMs / BUBBLE_POP_DURATION_MS)
    const spreadRadius = POP_SPREAD_START + t * POP_SPREAD_GROWTH
    const alpha = (1 - t) * 0.6

    for (let i = 0; i < POP_SPECK_COUNT; i++) {
      const angle = (i / POP_SPECK_COUNT) * Math.PI * 2 + b.wobblePhase
      const dist = spreadRadius * (0.6 + 0.4 * Math.sin(i * 1.7))
      const sx = b.x + Math.cos(angle) * dist
      const sy = b.y + Math.sin(angle) * dist - t * POP_UPWARD_FLICK
      const speckRadius = Math.max(0.4, POP_SPECK_RADIUS * (1 - t))

      ctx.fillStyle = `rgba(220, 235, 255, ${alpha})`
      ctx.beginPath()
      ctx.arc(sx, sy, speckRadius, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  function drawBubbles() {
    for (const b of bubbles) {
      if (b.popping) {
        drawBubblePop(b)
      } else {
        drawBubble(b)
      }
    }
  }

  function draw(time) {
    const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 0
    lastTime = time

    width = canvas.clientWidth
    height = canvas.clientHeight

    drawBackground()

    const t = time * 0.001
    for (const star of stars) {
      const twinkle = 0.5 + 0.5 * Math.sin(t * star.speed + star.phase)
      const opacity = star.baseOpacity * (0.4 + 0.6 * twinkle)
      ctx.beginPath()
      ctx.fillStyle = `rgba(255, 255, 255, ${opacity})`
      ctx.arc(star.x, star.y, star.radius, 0, Math.PI * 2)
      ctx.fill()
    }

    drawGlassTint()

    updateBubbles(time, dt)
    drawBubbles()

    animationId = requestAnimationFrame(draw)
  }

  return {
    start() {
      // Defensive: scenes.js always calls stop() before start(), so this
      // shouldn't currently be reachable — but without this guard, a second
      // call here would leak the first draw() loop (still self-rescheduling
      // via its own animationId assignment) since this would just overwrite
      // the variable stop() later cancels, not the original loop.
      if (animationId !== null) return

      initStars()
      bubbles = []
      lastTime = 0
      lastBubbleSpawnAt = 0
      bubbleSceneActive = true
      animationId = requestAnimationFrame(draw)
      if (foregroundEl) foregroundEl.classList.remove('hidden')
    },
    stop() {
      if (animationId !== null) cancelAnimationFrame(animationId)
      animationId = null
      bubbleSceneActive = false
      if (foregroundEl) foregroundEl.classList.add('hidden')
    },
  }
}
