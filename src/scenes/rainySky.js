import { drawRefractedDroplet, drawTeardropDroplet, drawWetTrail } from '../droplet.js'
import { drawImageCover, loadImage } from '../imageCover.js'

// Small seeded PRNG (mulberry32) — used ONLY for static droplet layout, so
// that population comes out identical on every scene start regardless of
// real randomness used everywhere else (rain, ambient droplets, lightning
// timing, etc., which are deliberately left on Math.random() and untouched).
// Returns a function producing floats in [0, 1), same interface as
// Math.random(), so it can be threaded through the existing helpers below.
function mulberry32(seed) {
  let t = seed >>> 0
  return function rand() {
    t += 0x6d2b79f5
    let r = t
    r = Math.imul(r ^ (r >>> 15), r | 1)
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

const RAIN_COUNT = 300
const MIN_FLASH_DELAY_MS = 20000
const MAX_FLASH_DELAY_MS = 40000

// Rain — rebuilt from scratch as a minimal, deliberately simple model after
// three rounds of targeted fixes (needle/bulge shape, stop-motion stutter)
// didn't resolve either issue. Each particle's depth (0 = far, 1 = near) is
// assigned once at spawn; speed/length/opacity/width are all derived from
// that depth ONCE at spawn via a single lerp() each — never recomputed,
// never re-randomized, per frame. The draw step (see drawRain) is a single
// flat-opacity stroke per line: no gradient, no per-length opacity/width
// variation, no shadowBlur, no rounded caps — nothing that could produce a
// bulge, and nothing recomputed every frame that could cause stutter.
const RAIN_SLOW_SPEED = 250 // px/sec, far particles
const RAIN_FAST_SPEED = 1050 // px/sec, near particles
const RAIN_MIN_WIDTH = 0.5
const RAIN_MAX_WIDTH = 1.3
const RAIN_MIN_OPACITY = 0.15
const RAIN_MAX_OPACITY = 0.32
const RAIN_MIN_LENGTH = 8
const RAIN_MAX_LENGTH = 20
const RAIN_MAX_DT = 0.1 // clamp so a backgrounded tab / stalled frame can't jump particles far in one step
const RAIN_WIND_RATIO = 0.35 // horizontal speed as a fraction of vertical speed — gives the rain a wind-blown slant

function lerp(a, b, t) {
  return a + (b - a) * t
}

function randInRange([min, max]) {
  return min + Math.random() * (max - min)
}

// Ambient window droplets — a mix of two behaviors, like real condensation:
// the vast majority just sit and refract the scene behind them (mostly
// tiny, a few medium, rare larger — matching real condensation coverage);
// a smaller subset actively slide down, elongated, leaving a fading wet trail.
const AMBIENT_DROPLET_TARGET = 100
const AMBIENT_POOLED_FRACTION = 0.85 // most droplets just sit there; sliding ones stay a minority
// Hard cap on how many sliding droplets (growing-in-place OR actively
// dripping — both count) can exist at once. AMBIENT_POOLED_FRACTION alone
// is just a per-droplet probability with no memory of how many sliding
// droplets already exist, so without this cap it settles around ~15 sliding
// droplets simultaneously (15% of the 100-droplet target), not 2. Enforced
// in createAmbientDroplet — see MAX_SLIDING_DROPLETS's callers.
const MAX_SLIDING_DROPLETS = 2
const AMBIENT_MERGE_DISTANCE_FACTOR = 0.6 // merge when centers are within this fraction of (r1+r2)
const POOLED_VY_RANGE = [0.3, 1.8] // px/sec — near-stationary
const SLIDING_VY_RANGE = [15, 45] // px/sec — a sliding droplet has actually broken free
// Trail length is capped by TIME, not distance — so it always represents
// roughly the last MAX_TRAIL_AGE_SECONDS of travel and fades/disappears
// within that window regardless of how fast a given droplet is sliding,
// rather than persisting indefinitely as a fixed-length streak.
const MAX_TRAIL_AGE_SECONDS = 1.4
const TRAIL_WIDTH_FACTOR = 0.55 // relative to droplet radius

// A sliding droplet no longer starts already at drip size — it spawns tiny,
// sits still while it visibly grows (rain accumulating into it), and only
// starts its slide/drip once it's reached a "mid-size" fraction of its
// final radius. The actual slide/trail/refraction logic once moving is
// completely unchanged — this only gates WHEN that logic starts running.
const SLIDING_GROW_START_RADIUS = 0.6
const SLIDING_GROW_DURATION_RANGE = [1, 2] // seconds, stationary while growing — timing unchanged
const SLIDING_GROW_MIDSIZE_FRACTION = 0.85 // fraction of finalRadius that triggers the slide to begin — raised from 0.5 so it grows noticeably ("a little big") larger before dripping

// Per-droplet opacity variety — applied via ctx.globalAlpha at each draw
// call site (works fine even for cached static droplets, since alpha is
// applied at blit time, not baked into the cache). Biased toward the
// delicate/see-through end overall, more so for smaller droplets, so most
// of the population reads as light glassy beads with a minority reading as
// more solid.
const DROPLET_DELICATE_OPACITY_RANGE = [0.25, 0.55]
const DROPLET_SOLID_OPACITY_RANGE = [0.6, 0.95]
const DROPLET_OPACITY_SIZE_REFERENCE = 8 // radius treated as "large" for the size-bias calculation below

function pickDropletOpacity(radius) {
  const sizeFrac = Math.min(1, radius / DROPLET_OPACITY_SIZE_REFERENCE)
  const delicateChance = 0.65 - sizeFrac * 0.3 // 0.65 for tiny droplets down to 0.35 for large ones
  return Math.random() < delicateChance ? randInRange(DROPLET_DELICATE_OPACITY_RANGE) : randInRange(DROPLET_SOLID_OPACITY_RANGE)
}

// A separate, fully static population layered on top of the above — no
// movement, no drift, generated once per scene start and left completely
// alone thereafter. Purely additive: doesn't read from or affect
// ambientDroplets in any way. Moderate count so the background stays
// clearly visible through the gaps, not obscured.
//
// The whole layout (positions, sizes, clusters) is generated from a SEEDED
// PRNG (see mulberry32 below) rather than Math.random(), so it comes out
// pixel-for-pixel identical every time the scene starts — same reload, same
// droplets, no per-refresh variation.
const STATIC_DROPLET_SEED = 42
const STATIC_DROPLET_COUNT = 360 // base scatter across the whole glass — skewed tiny/small, see pickStaticRadius

// Two distinct clutter-cluster patterns on top of the even scatter — real
// condensation doesn't spread perfectly evenly, and colonies of droplets
// vary in composition, not just density. Medium droplets are deliberately
// NOT part of either cluster type — they stay individually scattered in
// pickStaticRadius, matching how bigger drops are rarer and more spread out.
const STATIC_TINY_CLUSTER_COUNT = 4 // purely-tiny colonies, tightly packed
const STATIC_TINY_CLUSTER_SIZE = [5, 9] // droplets per cluster
const STATIC_TINY_CLUSTER_RADIUS_PX = 16

const STATIC_MIXED_CLUSTER_COUNT = 4 // tiny+small mixed together in the same patch
const STATIC_MIXED_CLUSTER_SIZE = [5, 8] // droplets per cluster
const STATIC_MIXED_CLUSTER_RADIUS_PX = 26

// A much larger, EXTRA population of purely tiny/small individual droplets,
// additive on top of the base scatter/clusters above, so the glass reads as
// heavily/densely spotted with rain — like a window during real heavy rain,
// not lightly spotted. Deliberately never rolls medium here — that
// population stays governed entirely by pickStaticRadius's own (now much
// rarer) medium chance.
const STATIC_EXTRA_TINY_SMALL_COUNT = 760
const STATIC_EXTRA_TINY_RANGE = [0.7, 2] // matches pickStaticRadius's own tiny range
const STATIC_EXTRA_SMALL_RANGE = [2, 4] // matches pickStaticRadius's own small range

// Static droplets never move, and the content directly behind them (rain
// passing through, subtle background motion) doesn't change fast enough to
// matter visually at a full 60fps resample — so each one's refraction is
// cached on its own small canvas and only actually re-sampled once every
// this many frames; every other frame just blits that cached canvas (one
// cheap drawImage, no sampling/gradients). Applies uniformly to every static
// droplet regardless of which population generated it (base scatter,
// clusters, or the extra tiny/small population below) — all of them flow
// through the same drawStaticDroplets() call site and its `cache` +
// `refreshEveryNFrames` options. With the population now numbering in the
// 800s for a convincingly heavy-rain look, this rate-limiting is what keeps
// that count affordable — resampling all of them every single frame would
// not be. Raised 4 -> 6 after the density pass grew this population to the
// 800s: at 4, ~1/4 of ~800+ droplets (~200) were still fully re-sampling
// every frame, on top of the ~100 uncached ambient droplets and 300 rain
// lines' own per-frame gradients — enough combined per-frame cost to drop
// the real frame rate, which read as stepped/stop-motion rain motion (the
// draw loop's dt clamp caps how far a frame can advance, so slower/uneven
// frame arrival shows up as jumpy steps rather than slow-but-smooth motion).
// At 6 rain was smoother but still not perfectly so, so raised again to 8 —
// roughly ~1/8 (~105) refresh per frame now instead of ~200 at the original
// 4. Density/positions are still completely unchanged, only how often each
// one's refraction content is resampled. If still not smooth at 8, the next
// lever is the actual static droplet COUNT (STATIC_DROPLET_COUNT /
// STATIC_EXTRA_TINY_SMALL_COUNT) or the ~100 uncached ambient droplets,
// rather than pushing this refresh interval much further (too infrequent a
// resample starts to visibly lag behind fast-moving rain passing behind
// a droplet).
//
// A later density pass raised STATIC_DROPLET_COUNT/STATIC_EXTRA_TINY_SMALL_COUNT
// again, into the ~1100s total — this interval was left as-is (not re-tuned)
// since that wasn't part of that pass's scope; if rain motion reads as
// stepped/stop-motion again, this is the first thing to revisit per the
// history above.
const STATIC_DROPLET_REFRESH_INTERVAL = 8

// Real art replacing the old procedural gradient+cloud background. The
// foreground is a window-frame painting with a transparent glass cutout —
// rendered as a separate full-bleed <img> ABOVE the fog canvas (which is a
// different DOM layer entirely, not something this scene's own canvas can
// draw above), with pointer-events disabled so drag/draw/erase input keeps
// reaching the layers beneath it untouched.
//
// NOTE: the brief referenced "background.jpg", but the actual asset that
// exists in the project is background.png — using the real file.
const BACKGROUND_SRC = '/assets/scenes/rainy/background.png'
const FOREGROUND_SRC = '/assets/scenes/rainy/foreground.png'

// Subtle overall mood darkening for the two static art layers — a touch
// moodier, not a dramatic crush of detail. Both expressed as brightness()
// filter reductions (1 = unchanged, 0 = black), kept as easily tunable
// constants since these are eyeballed against the actual rendered art.
const BACKGROUND_DARKEN_AMOUNT = 0.12
const FOREGROUND_DARKEN_AMOUNT = 0.12

// Fallback shown until (or if) the background image fails to load, so
// there's never a blank/black frame — same gradient this scene used before.
function drawFallbackBackground(ctx, width, height) {
  const gradient = ctx.createLinearGradient(0, 0, 0, height)
  gradient.addColorStop(0, '#10141f')
  gradient.addColorStop(1, '#2c3446')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
}

function createForegroundElement() {
  const root = document.getElementById('app')
  if (!root) return null

  const img = document.createElement('img')
  img.alt = ''
  img.src = FOREGROUND_SRC
  // z-[8] sits above the fog canvas (z-[5]) but below the UI overlay
  // buttons/switcher (z-10), matching the required top-most visual layer
  // while still leaving controls reachable. pointer-events-none means
  // mouse/touch drag, Shift+finger-draw, and Ctrl+palm-erase all keep
  // hitting the fog canvas beneath exactly as before.
  img.className = 'fixed inset-0 z-[8] h-screen w-screen object-cover pointer-events-none'
  img.style.filter = `brightness(${1 - FOREGROUND_DARKEN_AMOUNT})`
  img.classList.add('hidden')
  root.appendChild(img)
  return img
}

export function createRainySkyScene(canvas) {
  const ctx = canvas.getContext('2d')
  let animationId = null
  let width = 0
  let height = 0
  let raindrops = []
  let ambientDroplets = []
  let staticDroplets = []
  let flashIntensity = 0
  let nextFlashAt = 0
  let lastTime = 0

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
      console.warn('[rainySky]', error.message)
    })

  // Assigns a fresh random depth and derives speed/length/opacity/width from
  // it — each via ONE lerp() call, no per-attribute randomization on top —
  // so a line's whole look stays internally consistent with its own depth.
  // Called once at spawn and once again at each respawn (reassigning a
  // fresh depth on respawn, not preserving the old one, for visual variety
  // as each line recycles) — NEVER per frame.
  function assignRainDepth(particle) {
    const depth = Math.random()
    particle.depth = depth
    particle.speed = lerp(RAIN_SLOW_SPEED, RAIN_FAST_SPEED, depth)
    particle.width = lerp(RAIN_MIN_WIDTH, RAIN_MAX_WIDTH, depth)
    particle.opacity = lerp(RAIN_MIN_OPACITY, RAIN_MAX_OPACITY, depth)
    particle.length = lerp(RAIN_MIN_LENGTH, RAIN_MAX_LENGTH, depth)
    particle.windSpeed = particle.speed * RAIN_WIND_RATIO
  }

  function createRaindrop() {
    const particle = { x: Math.random() * width, y: Math.random() * height }
    assignRainDepth(particle)
    return particle
  }

  function respawnRaindrop(particle) {
    particle.x = Math.random() * width
    particle.y = -particle.length
    assignRainDepth(particle)
  }

  // Mostly tiny droplets, a smaller share medium, rare larger ones — matches
  // how real condensation actually covers glass (a fine scatter of small
  // beads, occasional bigger ones), not a uniform size distribution.
  function pickPooledRadius() {
    const roll = Math.random()
    if (roll < 0.7) return 1 + Math.random() * 1.5 // tiny: 1-2.5px
    if (roll < 0.95) return 2.5 + Math.random() * 2.5 // small-medium: 2.5-5px
    return 5 + Math.random() * 4 // rare larger: 5-9px
  }

  function countSlidingDroplets(droplets) {
    let count = 0
    for (const d of droplets) {
      if (d.type === 'sliding') count++
    }
    return count
  }

  // `existingDroplets` must reflect every droplet already created THIS
  // batch, not just whatever's currently in the outer ambientDroplets
  // variable — during initAmbientDroplets' initial population build, that
  // outer variable isn't assigned until the whole batch finishes, so a cap
  // check against it would see zero droplets and never actually trigger.
  function createAmbientDroplet(existingDroplets) {
    const atSlidingCap = countSlidingDroplets(existingDroplets) >= MAX_SLIDING_DROPLETS
    const isPooled = atSlidingCap ? true : Math.random() < AMBIENT_POOLED_FRACTION
    const [vyMin, vyMax] = isPooled ? POOLED_VY_RANGE : SLIDING_VY_RANGE
    const finalRadius = isPooled ? pickPooledRadius() : 3 + Math.random() * 5

    return {
      type: isPooled ? 'pooled' : 'sliding',
      x: Math.random() * width,
      baseX: 0, // set below
      // Pooled droplets still spawn above the top and drift in, as before.
      // Sliding droplets now spawn tiny AT their eventual on-glass position
      // (visible in the glass area, not off-screen) since they need to be
      // watched growing in place before they start sliding — spawning
      // off-screen would hide that entire growth phase.
      y: isPooled ? -10 - Math.random() * height * 0.5 : Math.random() * height,
      vy: vyMin + Math.random() * (vyMax - vyMin),
      radius: isPooled ? finalRadius : SLIDING_GROW_START_RADIUS,
      finalRadius,
      growElapsed: 0,
      growDuration: randInRange(SLIDING_GROW_DURATION_RANGE),
      // Pooled droplets have no growth phase at all — treated as already
      // "started" so the render/update logic below just treats them normally.
      hasStartedSliding: isPooled,
      wobbleAmp: isPooled ? 0.5 + Math.random() * 1 : 2 + Math.random() * 3, // pooled droplets barely wobble
      wobbleFreq: 0.4 + Math.random() * 0.8,
      wobblePhase: Math.random() * Math.PI * 2,
      wobbleT: 0,
      trailLength: 0, // grows while sliding, decays otherwise
      opacity: pickDropletOpacity(finalRadius),
    }
  }

  function initRain() {
    raindrops = Array.from({ length: RAIN_COUNT }, createRaindrop)
  }

  function initAmbientDroplets() {
    // Built incrementally (not via a single Array.from) so each droplet's
    // cap check can see every droplet already created earlier in this same
    // batch — see the comment on createAmbientDroplet.
    const droplets = []
    for (let i = 0; i < AMBIENT_DROPLET_TARGET; i++) {
      const d = createAmbientDroplet(droplets)
      d.baseX = d.x
      droplets.push(d)
    }
    ambientDroplets = droplets
  }

  // Static droplets skew heavily toward tiny/small — many tiny, many small,
  // only a FEW medium (noticeably rarer, not evenly split three ways).
  // Separate from pickPooledRadius so that helper stays untouched. Takes
  // the seeded `rand` so the whole static layout is deterministic.
  function pickStaticRadius(rand) {
    const roll = rand()
    if (roll < 0.5) return 0.8 + rand() * 1.2 // tiny: 0.8-2px
    if (roll < 0.92) return 2 + rand() * 2 // small: 2-4px
    return 4 + rand() * 3 // medium: 4-7px — only 8% of this population
  }

  function randomSquash(rand) {
    // Subtle per-droplet squash so each one reads as an organic, slightly
    // irregular bead rather than a mathematically perfect circle — still
    // clearly round, just not uniform (drawRefractedDroplet already
    // supports this via its squashY option, so no shape code is new).
    return 0.82 + rand() * 0.36
  }

  // Purely-tiny colonies — small, tightly-packed patches of only tiny
  // droplets, mimicking how condensation often beads up in little colonies.
  function createTinyClusters(rand) {
    const clustered = []
    const [countMin, countMax] = STATIC_TINY_CLUSTER_SIZE
    for (let c = 0; c < STATIC_TINY_CLUSTER_COUNT; c++) {
      const cx = rand() * width
      const cy = rand() * height
      const count = Math.round(countMin + rand() * (countMax - countMin))
      for (let i = 0; i < count; i++) {
        const angle = rand() * Math.PI * 2
        const dist = rand() * STATIC_TINY_CLUSTER_RADIUS_PX
        clustered.push({
          x: cx + Math.cos(angle) * dist,
          y: cy + Math.sin(angle) * dist,
          radius: 0.7 + rand() * 1.3, // tiny
          squashY: randomSquash(rand),
        })
      }
    }
    return clustered
  }

  // Mixed colonies — tiny AND small droplets interspersed within the same
  // patch (not size-segregated like a core/halo), matching how a single
  // condensation patch is rarely one uniform bead size.
  function createMixedClusters(rand) {
    const clustered = []
    const [countMin, countMax] = STATIC_MIXED_CLUSTER_SIZE
    for (let c = 0; c < STATIC_MIXED_CLUSTER_COUNT; c++) {
      const cx = rand() * width
      const cy = rand() * height
      const count = Math.round(countMin + rand() * (countMax - countMin))
      for (let i = 0; i < count; i++) {
        const angle = rand() * Math.PI * 2
        const dist = rand() * STATIC_MIXED_CLUSTER_RADIUS_PX
        const isTiny = rand() < 0.55
        clustered.push({
          x: cx + Math.cos(angle) * dist,
          y: cy + Math.sin(angle) * dist,
          radius: isTiny ? 0.7 + rand() * 1.3 : 2 + rand() * 2.5, // tiny or small
          squashY: randomSquash(rand),
        })
      }
    }
    return clustered
  }

  // A much larger, purely tiny/small individual scatter, additive on top of
  // the base scatter and clusters — never rolls medium, so that population
  // stays roughly as it already was while tiny/small density goes up a lot.
  function createExtraTinySmall(rand) {
    return Array.from({ length: STATIC_EXTRA_TINY_SMALL_COUNT }, () => {
      const isTiny = rand() < 0.6
      const [minR, maxR] = isTiny ? STATIC_EXTRA_TINY_RANGE : STATIC_EXTRA_SMALL_RANGE
      return {
        x: rand() * width,
        y: rand() * height,
        radius: minR + rand() * (maxR - minR),
        squashY: randomSquash(rand),
      }
    })
  }

  // Separate static population — generated once per scene start, never
  // updated afterward (no position mutation anywhere). Even scatter across
  // the whole glass area, plus purely-tiny and tiny+small mixed colonies,
  // plus a much larger extra tiny/small-only scatter. Driven entirely by the
  // seeded `rand` (STATIC_DROPLET_SEED), so this exact layout reproduces
  // identically on every scene start/page refresh.
  function initStaticDroplets() {
    const rand = mulberry32(STATIC_DROPLET_SEED)

    const scattered = Array.from({ length: STATIC_DROPLET_COUNT }, () => ({
      x: rand() * width,
      y: rand() * height,
      radius: pickStaticRadius(rand),
      squashY: randomSquash(rand),
    }))

    // Each droplet gets its own persistent `cache` object here — owned by
    // this droplet's data, passed to drawRefractedDroplet every frame so it
    // can stash/reuse a small rendered-look canvas across frames instead of
    // resampling from scratch every time. See STATIC_DROPLET_REFRESH_INTERVAL.
    // The cache's initial `frame` value only staggers WHICH frame each
    // droplet's cache refreshes on (a rendering-timing detail, invisible
    // either way) — not part of the deterministic layout itself, so it's
    // left on Math.random() rather than threaded through the seed. Opacity
    // is the same kind of rendering-only detail (not a layout property), so
    // it's also left on Math.random()/pickDropletOpacity rather than seeded.
    staticDroplets = scattered
      .concat(createTinyClusters(rand))
      .concat(createMixedClusters(rand))
      .concat(createExtraTinySmall(rand))
      .map((d) => ({
        ...d,
        opacity: pickDropletOpacity(d.radius),
        cache: { frame: Math.floor(Math.random() * STATIC_DROPLET_REFRESH_INTERVAL) },
      }))
  }

  // Same rendering function/style as the existing pooled droplets — just a
  // separate, never-moving population. Each one shows the real background
  // content refracted through it, exactly like drawRefractedDroplet already
  // does for ambientDroplets.
  //
  // Uses a tighter, zero-offset sample (vs. the wider default used
  // elsewhere) so the refracted patch stays centered directly on this
  // droplet's own (x, y) instead of drifting into neighboring background
  // content. Static droplets never move, so there's no motion to justify a
  // wide offset/scale — and a wide sample is what let a medium-sized
  // droplet near a sharp art boundary (e.g. the sky/cliffside edge) pick up
  // the wrong-colored region instead of what's actually behind its own
  // position.
  function drawStaticDroplets() {
    for (const d of staticDroplets) {
      ctx.save()
      ctx.globalAlpha = d.opacity
      drawRefractedDroplet(ctx, canvas, d.x, d.y, d.radius, {
        squashY: d.squashY,
        sampleOffsetX: 0,
        sampleOffsetY: 0,
        sampleScale: 1.15,
        cache: d.cache,
        refreshEveryNFrames: STATIC_DROPLET_REFRESH_INTERVAL,
      })
      ctx.restore()
    }
  }

  function scheduleNextFlash(now) {
    nextFlashAt = now + MIN_FLASH_DELAY_MS + Math.random() * (MAX_FLASH_DELAY_MS - MIN_FLASH_DELAY_MS)
  }

  function drawBackground() {
    if (backgroundLoaded) {
      ctx.save()
      ctx.filter = `brightness(${1 - BACKGROUND_DARKEN_AMOUNT})`
      drawImageCover(ctx, backgroundImage, width, height)
      ctx.restore()
    } else {
      drawFallbackBackground(ctx, width, height)
    }
  }

  // Rewritten from scratch: one flat-opacity stroke per particle, no
  // gradient, no per-length width/opacity variation, no shadow — nothing
  // that could produce a bulge. Position update is the ONLY position math
  // (x/y += speed * dt, clamped), so movement stays smooth frame-to-frame.
  // The stroke itself is drawn slanted by the same wind ratio as the
  // horizontal drift, so each line's angle matches the direction it's
  // actually moving in rather than falling straight while drifting sideways.
  function drawRain(dt) {
    const clampedDt = Math.min(dt, RAIN_MAX_DT)

    for (const particle of raindrops) {
      const endX = particle.x + particle.length * RAIN_WIND_RATIO
      const endY = particle.y + particle.length

      ctx.beginPath()
      ctx.moveTo(particle.x, particle.y)
      ctx.lineTo(endX, endY)
      ctx.strokeStyle = `rgba(200, 210, 225, ${particle.opacity})`
      ctx.lineWidth = particle.width
      ctx.lineCap = 'butt'
      ctx.shadowBlur = 0
      ctx.stroke()

      particle.x += particle.windSpeed * clampedDt
      particle.y += particle.speed * clampedDt

      if (particle.y > height) respawnRaindrop(particle)
    }
  }

  function drawLightning(time) {
    if (time >= nextFlashAt) {
      flashIntensity = 0.8
      scheduleNextFlash(time)
    }

    if (flashIntensity > 0.001) {
      ctx.fillStyle = `rgba(255, 255, 255, ${flashIntensity})`
      ctx.fillRect(0, 0, width, height)
      flashIntensity *= 0.85
    } else {
      flashIntensity = 0
    }
  }

  function mergeAmbientDroplets() {
    for (let i = 0; i < ambientDroplets.length; i++) {
      const a = ambientDroplets[i]
      if (!a) continue
      for (let j = i + 1; j < ambientDroplets.length; j++) {
        const b = ambientDroplets[j]
        if (!b) continue
        const dx = a.x - b.x
        const dy = a.y - b.y
        const dist = Math.hypot(dx, dy)
        if (dist < (a.radius + b.radius) * AMBIENT_MERGE_DISTANCE_FACTOR) {
          const big = a.radius >= b.radius ? a : b
          const small = a.radius >= b.radius ? b : a
          // Area-ish conserving combine, plus a small speed bump — a bigger
          // droplet slides a little faster once it's picked up more water.
          big.radius = Math.sqrt(big.radius * big.radius + small.radius * small.radius)
          big.vy = big.vy + small.vy * 0.2
          big.y = Math.max(a.y, b.y)
          big.baseX = big.x
          // A pooled droplet catching enough water from a merge breaks free
          // and starts sliding — real condensation does this too.
          if (a.type === 'sliding' || b.type === 'sliding') big.type = 'sliding'
          ambientDroplets.splice(ambientDroplets.indexOf(small), 1)
          return // one merge per frame is plenty; indices shifted so bail out
        }
      }
    }
  }

  function updateAndDrawAmbientDroplets(dt) {
    for (let i = ambientDroplets.length - 1; i >= 0; i--) {
      const d = ambientDroplets[i]
      d.wobbleT += dt

      // Growth phase: a sliding droplet that hasn't started sliding yet
      // grows in place (radius interpolates toward finalRadius) and does
      // NOT fall or wobble — it hasn't "broken free" yet. Once its radius
      // crosses the mid-size threshold, hasStartedSliding flips true and
      // every remaining line below (fall, wobble, trail, merge, render)
      // runs exactly as it always has.
      if (d.type === 'sliding' && !d.hasStartedSliding) {
        d.growElapsed = Math.min(d.growDuration, d.growElapsed + dt)
        const growT = d.growElapsed / d.growDuration
        // Grows toward MID-SIZE specifically (not toward finalRadius) over
        // the full growDuration — growDuration is "how long until it's
        // mid-size and starts sliding," not "how long until it's fully
        // grown." Interpolating toward finalRadius instead (the previous
        // bug) meant the mid-size threshold got crossed at under half of
        // growDuration, so droplets started sliding after well under a
        // second instead of the intended ~1-2s, then sat frozen at that
        // half-grown radius for the rest of their life (growth stops
        // entirely once sliding begins).
        const midsizeRadius = d.finalRadius * SLIDING_GROW_MIDSIZE_FRACTION
        d.radius = SLIDING_GROW_START_RADIUS + (midsizeRadius - SLIDING_GROW_START_RADIUS) * growT
        if (growT >= 1) {
          d.hasStartedSliding = true
        } else {
          continue // stays put this frame — no fall, no wobble, no trail/merge participation
        }
      }

      const fallen = d.vy * dt
      d.y += fallen
      d.x = d.baseX + Math.sin(d.wobbleT * d.wobbleFreq + d.wobblePhase) * d.wobbleAmp

      if (d.type === 'sliding') {
        // Capped at the distance this droplet covers in MAX_TRAIL_AGE_SECONDS
        // — so the trail always represents "the last ~1.4s of travel" and
        // fades out of existence within that window, regardless of speed.
        const maxTrailForSpeed = d.vy * MAX_TRAIL_AGE_SECONDS
        d.trailLength = Math.min(maxTrailForSpeed, d.trailLength + fallen)
      } else if (d.trailLength > 0) {
        d.trailLength = Math.max(0, d.trailLength - fallen) // shrinks back if it ever stops sliding
      }

      if (d.y - d.radius > height) {
        ambientDroplets.splice(i, 1)
      }
    }

    mergeAmbientDroplets()

    while (ambientDroplets.length < AMBIENT_DROPLET_TARGET) {
      const d = createAmbientDroplet(ambientDroplets)
      d.baseX = d.x
      ambientDroplets.push(d)
    }

    for (const d of ambientDroplets) {
      // A sliding droplet that hasn't started sliding yet (still growing in
      // place) renders through the round/pooled path below, not the
      // teardrop — it hasn't broken free or started moving, so it shouldn't
      // look elongated-in-motion yet either.
      if (d.type === 'sliding' && d.hasStartedSliding) {
        if (d.trailLength > 1) {
          ctx.save()
          ctx.globalAlpha = d.opacity
          drawWetTrail(ctx, canvas, d.x, d.y - d.radius * 0.5, d.trailLength, Math.max(1, d.radius * TRAIL_WIDTH_FACTOR))
          ctx.restore()
        }
        ctx.save()
        ctx.globalAlpha = d.opacity
        drawTeardropDroplet(ctx, canvas, d.x, d.y, d.radius, d.radius * 1.6)
        ctx.restore()
      } else {
        ctx.save()
        ctx.globalAlpha = d.opacity
        drawRefractedDroplet(ctx, canvas, d.x, d.y, d.radius)
        ctx.restore()
      }
    }
  }

  function draw(time) {
    const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 0
    lastTime = time

    width = canvas.clientWidth
    height = canvas.clientHeight

    drawBackground()
    drawRain(dt)
    updateAndDrawAmbientDroplets(dt)
    drawStaticDroplets()
    drawLightning(time)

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

      width = canvas.clientWidth
      height = canvas.clientHeight
      initRain()
      initAmbientDroplets()
      initStaticDroplets()
      lastTime = 0
      flashIntensity = 0
      nextFlashAt = 0
      scheduleNextFlash(performance.now())

      animationId = requestAnimationFrame(draw)
      if (foregroundEl) foregroundEl.classList.remove('hidden')
    },
    stop() {
      if (animationId !== null) cancelAnimationFrame(animationId)
      animationId = null
      if (foregroundEl) foregroundEl.classList.add('hidden')
    },
  }
}
