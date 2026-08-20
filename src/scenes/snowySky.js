import { drawImageCover, loadImage } from '../imageCover.js'

// Small seeded PRNG (mulberry32) — used ONLY for the static snow-accumulation
// layer below, so that layout comes out identical on every scene start
// regardless of the real randomness used for the falling snow particles
// (deliberately left on Math.random(), untouched). Same approach as the
// Rainy scene's seeded static droplet layout.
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

const FLAKE_COUNT = 750 // heavy, thick snowfall — up from 260; cheap per-particle draw (plain arc+fill), so this stays comfortable

// Shared wind — every particle drifts this same base direction/speed, so
// the overall snowfall reads as one consistent gentle diagonal slant
// (visible wind) rather than a scattered straight-down fall. Each particle
// still gets its own small variation on top (see createFlake) so it doesn't
// look mechanically uniform, but the shared component keeps the OVERALL
// trend consistent across all of them.
const WIND_DRIFT_PX_PER_SEC = 45
const WIND_DRIFT_VARIATION_PX_PER_SEC = 15 // +/- per-particle variation on top of the shared drift

// A small subset of the larger particles render as real six-pointed
// snowflake crystals instead of soft circles — a minority accent, not a
// system-wide shape change. Chance scales with the particle's own size
// (see createFlake), so it's biased toward the larger end of the range;
// these numbers average out to roughly 5-10% of all particles overall.
const CRYSTAL_CHANCE_BASE = 0.01
const CRYSTAL_CHANCE_SIZE_SCALE = 0.15
const CRYSTAL_SIZE_MULTIPLIER = 2.2 // crystal arm length vs. the flake's own radius — thin line art reads smaller than a filled circle of the same radius, so this compensates

function lerp(a, b, t) {
  return a + (b - a) * t
}

function lerpRange(farRange, nearRange, depth) {
  return [lerp(farRange[0], nearRange[0], depth), lerp(farRange[1], nearRange[1], depth)]
}

function randInRange([min, max]) {
  return min + Math.random() * (max - min)
}

// Depth-based physics for the CIRCULAR flakes only (same concept as the
// Rainy scene's rain depth) — crystal flakes deliberately do not use any of
// this, see createFlake. Each circular flake gets a random depth (0 = far,
// 1 = near) at spawn; size/speed/opacity are all interpolated smoothly
// across that single value via lerpRange rather than two hard categories.
const FLAKE_FAR_RADIUS_RANGE = [0.5, 1.3] // down to genuinely micro at the far end
const FLAKE_NEAR_RADIUS_RANGE = [2, 4.2]
const FLAKE_FAR_SPEED_RANGE = [10, 22]
const FLAKE_NEAR_SPEED_RANGE = [35, 70]
const FLAKE_FAR_OPACITY_RANGE = [0.15, 0.3] // muted
const FLAKE_NEAR_OPACITY_RANGE = [0.55, 0.9]

// Fluffy/soft look — feathered radial-gradient edge (see drawFluffyFlake)
// instead of a hard-edged circle, plus small per-flake variation in edge
// softness and roundness so they don't all look identical.
const FLAKE_SOFTNESS_RANGE = [0.3, 0.6] // gradient mid-stop position — lower = softer/fuzzier edge
const FLAKE_SQUASH_RANGE = [0.8, 1.2] // per-flake roundness variation

// Static snow-accumulation layer — small soft clumps of snow sitting on the
// glass itself, architecturally the same position as the Rainy scene's
// static droplet layer (decorative, between the background/particle content
// and the fog canvas — this scene's own canvas sits below the fog canvas's
// DOM layer regardless of draw order within it, so drawing this after the
// falling snow but still on THIS canvas already achieves that stacking).
// Unlike water droplets, snow doesn't act as a lens — no refraction
// sampling here, just soft white/off-white blobs with a blurred-looking
// edge (built from several overlapping soft-edged circles per clump, not a
// single sharp circle, so it reads as an irregular cluster of snow).
const SNOW_ACCUM_SEED = 7

// Bottom — one CONTINUOUS uneven mound (a filled shape with a wavy upper
// silhouette, built from summed sine waves) rather than separate clumps, so
// there are never gaps between "piles" — it's one drift, thick in some
// spots and thin in others.
const SNOW_ACCUM_BOTTOM_BAND_FRACTION = 0.12 // bottom 12% of the glass height reserved for the mound's possible relief
const SNOW_ACCUM_MOUND_BASELINE_FRACTION = 0.35 // resting depth of the pile within that band (fraction of band height, from the bottom)
const SNOW_ACCUM_MOUND_MIN_DEPTH_FRACTION = 0.12 // thinnest the mound ever gets, so it never fully vanishes at a dip (no visible gap)
const SNOW_ACCUM_MOUND_LUMP_COUNT = 22 // subtle surface texture bumps, clipped INTO the mound — not separate floating shapes

// Top — a light, sparse dusting of small individual flecks (not clumps),
// distinctly lighter/sparser than the bottom mound.
const SNOW_ACCUM_TOP_COUNT = 22
const SNOW_ACCUM_TOP_BAND_FRACTION = 0.08
const SNOW_ACCUM_TOP_FLECK_RADIUS_RANGE = [1.5, 4]

// Middle — a few sparse individual clumps, unchanged from before.
const SNOW_ACCUM_MIDDLE_COUNT = 14
const SNOW_ACCUM_MIDDLE_SIZE_RANGE = [3, 7]

// A much larger, broader scatter of small clumps across the ENTIRE glass
// area, additive on top of the bottom mound / top dusting / sparse middle
// scatter above — this is what makes the glass read as noticeably more
// snow-stuck-to-it overall, not just at the top/bottom edges. Mostly small,
// a few slightly larger, reusing the exact same drawSnowClump rendering.
const SNOW_ACCUM_SCATTER_COUNT = 220
const SNOW_ACCUM_SCATTER_SIZE_RANGE = [2, 6]
const SNOW_ACCUM_SCATTER_LARGE_CHANCE = 0.12 // a few slightly larger than the rest
const SNOW_ACCUM_SCATTER_LARGE_SIZE_RANGE = [6, 9]

// Faint frosted/icy cast over the glass — same restrained-opacity approach
// as the Rainy scene's cool glass tint, tuned a touch colder/frostier here.
// Unlike Rainy's tint (drawn on a SEPARATE canvas layer sitting ABOVE the
// fog canvas, which is why that one needed its opacity turned down after
// the fog-visibility fix), this is drawn directly onto THIS scene's own
// canvas — the same canvas as the background/particles/accumulation above,
// which sits entirely below the fog canvas's DOM layer. That means it can
// never dim fog at all, by construction, without needing the same
// opacity-tuning workaround Rainy needed.
const SNOW_TINT_COLOR = 'rgba(225, 240, 250, 0.1)'

// Real art replacing the old procedural gradient background, same pattern
// as the Rainy scene: the foreground is a window-frame painting with a
// transparent glass cutout — rendered as a separate full-bleed <img> ABOVE
// the fog canvas (a different DOM layer entirely, not something this
// scene's own canvas can draw above), with pointer-events disabled so
// drag/draw/erase input keeps reaching the layers beneath it untouched.
// NOTE: the brief referenced "background.jpg", but the actual asset that
// exists in the project is background.png — using the real file (same
// situation as the Rainy scene's background).
const BACKGROUND_SRC = '/assets/scenes/snowy/background.png'
const FOREGROUND_SRC = '/assets/scenes/snowy/foreground.png'

// Fallback shown until (or if) the background image fails to load, so
// there's never a blank/black frame — same gradient this scene used before.
function drawFallbackBackground(ctx, width, height) {
  const gradient = ctx.createLinearGradient(0, 0, 0, height)
  gradient.addColorStop(0, '#c9d6e3')
  gradient.addColorStop(1, '#8fa3b8')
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
  img.classList.add('hidden')
  root.appendChild(img)
  return img
}

export function createSnowySkyScene(canvas) {
  const ctx = canvas.getContext('2d')
  let animationId = null
  let width = 0
  let height = 0
  let flakes = []
  let lastTime = 0

  // Baked once per start() onto its own offscreen canvas rather than redrawn
  // every frame — this layer is static (~550 overlapping soft-gradient
  // circles total), so recomputing all those gradients every frame would be
  // real per-frame cost for zero visual benefit. Every frame just blits this
  // cached canvas once, same "cache the static thing" approach used for the
  // Rainy scene's static droplets.
  let snowAccumCanvas = null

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
      console.warn('[snowySky]', error.message)
    })

  function createFlake() {
    // Crystal/non-crystal decision uses the ORIGINAL flat size distribution
    // from before this pass, deliberately untouched — crystal flakes must
    // keep behaving exactly as they did before depth-based physics existed.
    // Only non-crystal (circular) flakes below get the new system.
    const baseRadius = 1 + Math.random() * 2.5
    const sizeFrac = (baseRadius - 1) / 2.5
    const isCrystal = Math.random() < CRYSTAL_CHANCE_BASE + sizeFrac * CRYSTAL_CHANCE_SIZE_SCALE

    const shared = {
      x: Math.random() * width,
      y: Math.random() * height,
      // Shared wind drift (consistent direction across all particles) plus a
      // small per-particle variation, instead of the old fully-random
      // (Math.random() - 0.5) drift which had no shared direction at all.
      // Applies identically to crystal and circular flakes alike.
      drift: WIND_DRIFT_PX_PER_SEC + (Math.random() - 0.5) * 2 * WIND_DRIFT_VARIATION_PX_PER_SEC,
      wobbleSpeed: 0.5 + Math.random() * 1.5,
      wobblePhase: Math.random() * Math.PI * 2,
      rotation: Math.random() * Math.PI * 2, // fixed per flake — no per-frame spin cost, just static variety
    }

    if (isCrystal) {
      return {
        ...shared,
        radius: baseRadius,
        speed: 20 + Math.random() * 40,
        opacity: 0.4 + Math.random() * 0.5,
        isCrystal: true,
        squashY: 1,
        softness: 0.5,
      }
    }

    // Depth (0 = far, 1 = near) drives size/speed/opacity together via
    // lerpRange, so a given flake's whole look is internally consistent
    // with its own simulated distance instead of each attribute rolled
    // separately.
    const depth = Math.random()
    return {
      ...shared,
      radius: randInRange(lerpRange(FLAKE_FAR_RADIUS_RANGE, FLAKE_NEAR_RADIUS_RANGE, depth)),
      speed: randInRange(lerpRange(FLAKE_FAR_SPEED_RANGE, FLAKE_NEAR_SPEED_RANGE, depth)),
      opacity: randInRange(lerpRange(FLAKE_FAR_OPACITY_RANGE, FLAKE_NEAR_OPACITY_RANGE, depth)),
      isCrystal: false,
      depth,
      // Fluffy/soft variety — different per flake so they don't all look
      // identical, per the "soft fluffy puffs, not uniform" requirement.
      squashY: randInRange(FLAKE_SQUASH_RANGE),
      softness: randInRange(FLAKE_SOFTNESS_RANGE),
    }
  }

  function initFlakes() {
    flakes = Array.from({ length: FLAKE_COUNT }, createFlake)
  }

  // Soft, feathered circular flake — a radial gradient (opaque-ish center
  // fading out well before the true edge) drawn on a slightly squashed
  // ellipse, instead of a flat-filled hard-edged circle. `softness` (the
  // gradient's mid-stop position) and `squashY` both vary per flake so the
  // population reads as varied fluffy puffs rather than identical dots.
  function drawFluffyFlake(targetCtx, x, y, radius, squashY, opacity, softness) {
    const ry = radius * squashY
    const gradient = targetCtx.createRadialGradient(x, y, 0, x, y, Math.max(radius, ry))
    gradient.addColorStop(0, `rgba(255, 255, 255, ${opacity})`)
    gradient.addColorStop(softness, `rgba(255, 255, 255, ${opacity * 0.55})`)
    gradient.addColorStop(1, 'rgba(255, 255, 255, 0)')
    targetCtx.fillStyle = gradient
    targetCtx.beginPath()
    targetCtx.ellipse(x, y, radius, ry, 0, 0, Math.PI * 2)
    targetCtx.fill()
  }

  // Draws a simple six-pointed snowflake crystal at the origin of a
  // translated/rotated context (see the caller) — six arms radiating out,
  // each with two small sub-branches, plus a couple of brighter sparkle
  // points for a delicate crystalline glint. All strokes/small fills, no
  // gradients — kept cheap since it's still called for every crystal flake
  // every frame, even though that's only a small minority of particles.
  function drawSnowflakeShape(targetCtx, armLength) {
    targetCtx.lineWidth = Math.max(0.6, armLength * 0.09)
    targetCtx.lineCap = 'round'

    for (let arm = 0; arm < 6; arm++) {
      targetCtx.save()
      targetCtx.rotate((arm * Math.PI) / 3)

      targetCtx.beginPath()
      targetCtx.moveTo(0, 0)
      targetCtx.lineTo(0, -armLength)
      targetCtx.stroke()

      const branchY = -armLength * 0.6
      const branchLen = armLength * 0.3
      targetCtx.beginPath()
      targetCtx.moveTo(0, branchY)
      targetCtx.lineTo(-branchLen * 0.8, branchY - branchLen * 0.55)
      targetCtx.moveTo(0, branchY)
      targetCtx.lineTo(branchLen * 0.8, branchY - branchLen * 0.55)
      targetCtx.stroke()

      targetCtx.restore()
    }

    // Subtle sparkle — a couple of slightly brighter points along two arms.
    targetCtx.fillStyle = 'rgba(255, 255, 255, 0.95)'
    const sparkleRadius = Math.max(0.5, armLength * 0.1)
    targetCtx.beginPath()
    targetCtx.arc(0, -armLength * 0.55, sparkleRadius, 0, Math.PI * 2)
    targetCtx.fill()

    targetCtx.save()
    targetCtx.rotate((2 * Math.PI) / 3)
    targetCtx.beginPath()
    targetCtx.arc(0, -armLength * 0.55, sparkleRadius, 0, Math.PI * 2)
    targetCtx.fill()
    targetCtx.restore()
  }

  // Draws one irregular soft clump: several overlapping soft-edged circles
  // (radial gradient, fading to transparent) clustered around (cx, cy)
  // rather than one crisp circle — reads as a small uneven patch of
  // gathered snow instead of a geometric dot.
  function drawSnowClump(targetCtx, rand, cx, cy, radius) {
    const puffCount = 3 + Math.floor(rand() * 3) // 3-5 overlapping puffs
    for (let i = 0; i < puffCount; i++) {
      const angle = rand() * Math.PI * 2
      const dist = rand() * radius * 0.45
      const puffRadius = radius * (0.55 + rand() * 0.45)
      const px = cx + Math.cos(angle) * dist
      const py = cy + Math.sin(angle) * dist

      const gradient = targetCtx.createRadialGradient(px, py, 0, px, py, puffRadius)
      gradient.addColorStop(0, 'rgba(240, 248, 255, 0.85)')
      gradient.addColorStop(0.6, 'rgba(240, 248, 255, 0.5)')
      gradient.addColorStop(1, 'rgba(240, 248, 255, 0)')
      targetCtx.fillStyle = gradient
      targetCtx.beginPath()
      targetCtx.arc(px, py, puffRadius, 0, Math.PI * 2)
      targetCtx.fill()
    }
  }

  // Draws one small, faint individual fleck for the top dusting — a single
  // soft dot (not an overlapping multi-puff clump like drawSnowClump), and
  // noticeably lower-opacity so it blends into the frost tint drawn later
  // rather than standing out as its own distinct shape.
  function drawSnowFleck(targetCtx, cx, cy, radius) {
    const gradient = targetCtx.createRadialGradient(cx, cy, 0, cx, cy, radius)
    gradient.addColorStop(0, 'rgba(240, 248, 255, 0.4)')
    gradient.addColorStop(1, 'rgba(240, 248, 255, 0)')
    targetCtx.fillStyle = gradient
    targetCtx.beginPath()
    targetCtx.arc(cx, cy, radius, 0, Math.PI * 2)
    targetCtx.fill()
  }

  // Traces the mound's wavy upper silhouette — a closed shape running the
  // full width of the glass, bottom edge flush with `height`, top edge
  // undulating via a few summed sine octaves (seeded) so it varies
  // irregularly across the width instead of being a uniform band. Returns
  // the sampled points plus the vertical range they span, since the caller
  // needs that range to build a gradient that fades smoothly toward
  // whichever point is locally highest.
  function traceSnowMoundPath(targetCtx, rand, width, height) {
    const bandHeight = height * SNOW_ACCUM_BOTTOM_BAND_FRACTION
    const baselineY = height - bandHeight * SNOW_ACCUM_MOUND_BASELINE_FRACTION
    const maxRise = bandHeight * (1 - SNOW_ACCUM_MOUND_BASELINE_FRACTION) // how far above baseline a peak can reach
    const minDepth = bandHeight * SNOW_ACCUM_MOUND_MIN_DEPTH_FRACTION // thinnest the mound is ever allowed to get

    // A few sine octaves at different frequencies/phases/amplitudes, summed,
    // give an irregular (not perfectly periodic-looking) wavy silhouette —
    // same idea as the organic fog-boundary noise elsewhere in this project.
    const octaves = [
      { freq: 1.5 + rand() * 1.5, amp: maxRise * 0.55, phase: rand() * Math.PI * 2 },
      { freq: 4 + rand() * 3, amp: maxRise * 0.3, phase: rand() * Math.PI * 2 },
      { freq: 9 + rand() * 5, amp: maxRise * 0.18, phase: rand() * Math.PI * 2 },
    ]

    const steps = Math.max(24, Math.round(width / 10))
    const points = []
    let minY = baselineY

    for (let i = 0; i <= steps; i++) {
      const xFrac = i / steps
      const x = xFrac * width
      let rise = 0
      for (const o of octaves) rise += Math.sin(xFrac * Math.PI * 2 * o.freq + o.phase) * o.amp
      // Clamp so the mound never dips thinner than minDepth (guarantees no
      // visible gap anywhere along the width) while still allowing genuine
      // peaks and valleys above that floor.
      const y = Math.min(height - minDepth, baselineY - rise)
      points.push({ x, y })
      if (y < minY) minY = y
    }

    targetCtx.beginPath()
    targetCtx.moveTo(width, height)
    targetCtx.lineTo(0, height)
    for (const p of points) targetCtx.lineTo(p.x, p.y)
    targetCtx.lineTo(width, height)
    targetCtx.closePath()

    return { points, minY, baselineY }
  }

  // Draws the bottom accumulation as ONE continuous piled mound instead of
  // separate blobs: a wavy-silhouette fill (fading smoothly from clear glass
  // at its highest points down to solidly opaque at the true bottom edge —
  // no hard cutoff line), with a handful of low-contrast lumps clipped
  // inside it for surface texture, blended into the mound rather than
  // floating as distinct shapes on top of it.
  function drawSnowMound(targetCtx, rand, width, height) {
    targetCtx.save()
    const { minY, baselineY } = traceSnowMoundPath(targetCtx, rand, width, height)
    targetCtx.clip()

    // Opacity ramps from fully transparent at the very tip of the highest
    // peaks (minY) up to near-full RIGHT AT the mound's resting baseline —
    // not gradually across the whole [minY, height] range. Everything at or
    // below the baseline (the bulk of the pile's actual body) should read as
    // solidly opaque snow, only the thin sliver of relief ABOVE the baseline
    // (individual peaks poking up) should carry any real translucency. The
    // previous fixed 0.4-stop-at-0.55-opacity put much of the resting body
    // itself in a half-transparent zone, letting the background bleed
    // through as a visible tinge instead of reading as solid snow.
    const baselineStop = Math.min(0.95, (baselineY - minY) / (height - minY))
    const gradient = targetCtx.createLinearGradient(0, minY, 0, height)
    gradient.addColorStop(0, 'rgba(240, 248, 255, 0)')
    gradient.addColorStop(baselineStop, 'rgba(240, 248, 255, 0.92)')
    gradient.addColorStop(1, 'rgba(240, 248, 255, 0.98)')
    targetCtx.fillStyle = gradient
    targetCtx.fillRect(0, minY, width, height - minY)

    // Subtle lumpy texture — low-opacity soft highlights clipped to the
    // mound's own silhouette, so they can only ever brighten its surface
    // slightly, never appear as separate shapes poking above/outside it.
    for (let i = 0; i < SNOW_ACCUM_MOUND_LUMP_COUNT; i++) {
      const lx = rand() * width
      const ly = baselineY - rand() * (baselineY - minY) * 0.9
      const lr = 18 + rand() * 32
      const lumpGradient = targetCtx.createRadialGradient(lx, ly, 0, lx, ly, lr)
      lumpGradient.addColorStop(0, 'rgba(255, 255, 255, 0.22)')
      lumpGradient.addColorStop(1, 'rgba(255, 255, 255, 0)')
      targetCtx.fillStyle = lumpGradient
      targetCtx.beginPath()
      targetCtx.arc(lx, ly, lr, 0, Math.PI * 2)
      targetCtx.fill()
    }

    targetCtx.restore()
  }

  // Bakes the whole static accumulation layer onto its own offscreen canvas
  // once, seeded so the exact same pattern reproduces on every scene start —
  // one continuous piled mound along the bottom, a light sparse dusting of
  // flecks along the top, and a few sparse individual clumps across the
  // middle.
  function initSnowAccumulation() {
    const dpr = window.devicePixelRatio || 1
    snowAccumCanvas = document.createElement('canvas')
    snowAccumCanvas.width = Math.max(1, Math.round(width * dpr))
    snowAccumCanvas.height = Math.max(1, Math.round(height * dpr))
    const accCtx = snowAccumCanvas.getContext('2d')
    accCtx.scale(dpr, dpr)

    const rand = mulberry32(SNOW_ACCUM_SEED)

    drawSnowMound(accCtx, rand, width, height)

    for (let i = 0; i < SNOW_ACCUM_TOP_COUNT; i++) {
      const cx = rand() * width
      const cy = rand() * height * SNOW_ACCUM_TOP_BAND_FRACTION
      const [minR, maxR] = SNOW_ACCUM_TOP_FLECK_RADIUS_RANGE
      drawSnowFleck(accCtx, cx, cy, minR + rand() * (maxR - minR))
    }

    const middleTop = height * SNOW_ACCUM_TOP_BAND_FRACTION
    const middleSpan = height * (1 - SNOW_ACCUM_TOP_BAND_FRACTION - SNOW_ACCUM_BOTTOM_BAND_FRACTION)
    for (let i = 0; i < SNOW_ACCUM_MIDDLE_COUNT; i++) {
      const cx = rand() * width
      const cy = middleTop + rand() * middleSpan
      const [minR, maxR] = SNOW_ACCUM_MIDDLE_SIZE_RANGE
      drawSnowClump(accCtx, rand, cx, cy, minR + rand() * (maxR - minR))
    }

    // Much broader scatter, additive on top of everything above — random
    // positions across the WHOLE glass area, not confined to any band.
    for (let i = 0; i < SNOW_ACCUM_SCATTER_COUNT; i++) {
      const cx = rand() * width
      const cy = rand() * height
      const isLarge = rand() < SNOW_ACCUM_SCATTER_LARGE_CHANCE
      const [minR, maxR] = isLarge ? SNOW_ACCUM_SCATTER_LARGE_SIZE_RANGE : SNOW_ACCUM_SCATTER_SIZE_RANGE
      drawSnowClump(accCtx, rand, cx, cy, minR + rand() * (maxR - minR))
    }
  }

  function drawSnowAccumulation() {
    if (!snowAccumCanvas) return
    ctx.drawImage(snowAccumCanvas, 0, 0, width, height)
  }

  function drawGlassTint() {
    ctx.fillStyle = SNOW_TINT_COLOR
    ctx.fillRect(0, 0, width, height)
  }

  function drawBackground(targetCtx) {
    if (backgroundLoaded) {
      drawImageCover(targetCtx, backgroundImage, width, height)
    } else {
      drawFallbackBackground(targetCtx, width, height)
    }
  }

  function draw(time) {
    const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 0
    lastTime = time

    width = canvas.clientWidth
    height = canvas.clientHeight

    drawBackground(ctx)

    const t = time * 0.001
    for (const flake of flakes) {
      flake.y += flake.speed * dt
      flake.x += flake.drift * dt

      const wobble = Math.sin(t * flake.wobbleSpeed + flake.wobblePhase) * 12
      const drawX = flake.x + wobble

      if (flake.isCrystal) {
        ctx.globalAlpha = flake.opacity
        ctx.save()
        ctx.translate(drawX, flake.y)
        ctx.rotate(flake.rotation)
        ctx.strokeStyle = 'white'
        drawSnowflakeShape(ctx, flake.radius * CRYSTAL_SIZE_MULTIPLIER)
        ctx.restore()
      } else {
        // drawFluffyFlake bakes opacity into its own gradient stops
        // directly, so globalAlpha stays at 1 here rather than double-
        // applying it.
        ctx.globalAlpha = 1
        drawFluffyFlake(ctx, drawX, flake.y, flake.radius, flake.squashY, flake.opacity, flake.softness)
      }

      if (flake.y > height + 10) {
        flake.y = -10
        flake.x = Math.random() * width
      }
      if (flake.x < -30) flake.x = width + 30
      if (flake.x > width + 30) flake.x = -30
    }
    ctx.globalAlpha = 1

    drawSnowAccumulation()
    drawGlassTint()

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
      initFlakes()
      initSnowAccumulation()
      lastTime = 0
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
