import { drawImageCover } from './imageCover.js'

// Ambient "this is glass, not a flat image" treatment for the window
// opening. Sits as its own canvas layer between the fog canvas and the
// foreground frame image, clipped to exactly the frame's transparent
// cutout (derived from the foreground image's own alpha channel, so it's
// pixel-aligned with the real opening rather than a guessed rectangle).
//
// All tuning knobs live here, together, since they'll need visual passes.

// 1. Cool tint — flat overlay across the whole glass area. This canvas
// sits ABOVE the fog canvas in the DOM (z-[7] vs fog's z-[5], see the note
// on the canvas element below), and this tint is drawn across the FULL
// glass opening every frame — including wherever fog currently is — so its
// opacity directly dims fog visibility, not just the background. Kept low
// enough here that fog stays clearly visible through it; raise cautiously.
const TINT_COLOR = 'rgba(170, 195, 220, 0.07)'

// 2. Edge vignette — soft inner-shadow falloff near the frame. Same
// above-fog stacking caveat as the tint above: this darkens whatever is
// underneath it near the glass edges, fog included, so it's kept moderate
// rather than the near-half-black it was at 0.48.
const VIGNETTE_STRENGTH = 0.28 // max darkness at the very edge, 0-1
const VIGNETTE_SIZE_PX = 70 // how far inward the falloff extends (device px)

// 3. Refraction ripple — the main "this is glass" cue. A coarse grid of the
// scene canvas is redrawn with a small sine-based per-cell displacement, on
// top of the real (undistorted) scene showing through from the layers
// beneath this one.
//
// This canvas sits ABOVE the fog canvas (z-[5] vs this at z-[7]) as a
// separate DOM layer, so it can only ever be a TRANSLUCENT overlay — going
// opaque here would visually cover the fog/wipe/drip layer underneath it,
// which must stay fully visible per the fog system's own requirements.
// Given that constraint, the fix for "doubled/ghosted" is to make the
// offset duplicate's contribution small enough that it reads as a faint
// shimmer rather than a second visible image: both a low opacity AND a
// small displacement amplitude matter here — either one too strong on its
// own is enough to look like anaglyph-without-glasses. The dimming/haze
// mood should come from the tint + vignette below, not from cranking this
// up as a haze source (that's what made it too strong last time).
// GRID_PX was 64 (raised to 96 below) — see the note on drawRefraction:
// the whole grid MUST be redrawn together, in one frame, using one shared
// snapshot of the source scene, because it samples a constantly-animating
// source (rain lines moving every frame). A prior attempt to stagger which
// cells redraw across different frames (to spread out this pass's cost)
// broke that invariant: neighboring cells ended up sampling the moving
// scene at genuinely different instants, which showed up as a visible grid
// of seams everywhere adjacent cells' rain-line positions no longer lined
// up. That approach was reverted. Raising the cell size instead cuts the
// cost of the still-all-at-once burst by reducing how many cells there are
// (roughly 510 -> 225 cells for a 1920x1080 viewport) without touching the
// coherence guarantee.
const REFRACTION_GRID_PX = 96
const REFRACTION_AMPLITUDE_PX = 1
const REFRACTION_SPEED = 0.4
const REFRACTION_OPACITY = 0.12
// How often the refraction pattern is actually RE-SAMPLED and redrawn. Its
// own cached result is still composited into the glass layer every frame
// (see `update` below) — only the underlying content refreshes this
// infrequently. This also matters for a second reason beyond performance:
// the scene canvas it samples from includes fast-moving rain lines, so
// resampling every frame at full rate picks up drastically different
// content almost every time — a real flicker source, not just a display
// artifact. Updating a few times a second instead smooths that out while
// keeping the ripple itself reading as slow and gentle either way.
//
// This full-grid redraw still happens all in ONE frame every N frames (not
// spread across frames — see the GRID_PX note above for why not), so it's
// still a periodic burst of ~225 drawImage calls rather than a perfectly
// flat per-frame cost. Raised 8 -> 10 to make that burst occur slightly
// less often, on top of the ~2.2x fewer cells from the larger grid size —
// if the rain-performance stutter from a few passes ago reappears (as
// opposed to the seam/mesh problem this change fixes), that periodic burst
// — not the static droplet population — is the remaining lever, most
// likely via reducing REFRACTION_OPACITY/AMPLITUDE further or accepting a
// coarser GRID_PX still.
const REFRACTION_UPDATE_EVERY_N_FRAMES = 10

export function createGlassEffects() {
  let maskCanvas = null // device-px sized; white = glass (transparent in foreground.png), transparent = frame
  let vignetteCanvas = null // precomputed edge-darkening, same size/alignment as maskCanvas
  let refractionCanvas = null // CSS-px-sized cache of the last-drawn refraction pass — see REFRACTION_UPDATE_EVERY_N_FRAMES
  let refractionCtx = null
  let refractionCanvasWidth = 0
  let refractionCanvasHeight = 0
  let frameCounter = 0

  /** Rebuild the glass mask + vignette from the foreground image. Call once on load and again on resize. */
  function buildMask(foregroundImg, cssWidth, cssHeight, dpr) {
    if (!foregroundImg || !foregroundImg.naturalWidth) return

    const w = Math.max(1, Math.round(cssWidth * dpr))
    const h = Math.max(1, Math.round(cssHeight * dpr))

    maskCanvas = document.createElement('canvas')
    maskCanvas.width = w
    maskCanvas.height = h
    const maskCtx = maskCanvas.getContext('2d')
    maskCtx.fillStyle = 'white'
    maskCtx.fillRect(0, 0, w, h)
    // Erase wherever the frame art is opaque, using the exact same cover-fit
    // math the foreground <img> uses via CSS — what's left (still white) is
    // precisely the transparent glass cutout, pixel-aligned with it.
    maskCtx.globalCompositeOperation = 'destination-out'
    drawImageCover(maskCtx, foregroundImg, w, h)
    maskCtx.globalCompositeOperation = 'source-over'

    vignetteCanvas = buildVignette(maskCanvas, w, h)
  }

  function buildVignette(mask, w, h) {
    const blurred = document.createElement('canvas')
    blurred.width = w
    blurred.height = h
    const blurredCtx = blurred.getContext('2d')
    blurredCtx.filter = `blur(${VIGNETTE_SIZE_PX}px)`
    blurredCtx.drawImage(mask, 0, 0)

    const sharpData = mask.getContext('2d').getImageData(0, 0, w, h)
    const blurredData = blurredCtx.getImageData(0, 0, w, h)

    const out = document.createElement('canvas')
    out.width = w
    out.height = h
    const outCtx = out.getContext('2d')
    const outData = outCtx.createImageData(w, h)

    // Blurring softens/shrinks the mask's edge; the difference between the
    // sharp and blurred alpha at a point is largest right at the boundary
    // and fades to ~0 toward the interior — exactly an inner-edge falloff.
    for (let i = 3; i < sharpData.data.length; i += 4) {
      const sharpAlpha = sharpData.data[i]
      const blurredAlpha = blurredData.data[i]
      const edgeFalloff = Math.max(0, sharpAlpha - blurredAlpha) / 255
      outData.data[i - 3] = 0 // R
      outData.data[i - 2] = 0 // G
      outData.data[i - 1] = 0 // B
      outData.data[i] = Math.min(255, edgeFalloff * VIGNETTE_STRENGTH * 255 * 2) // A
    }
    outCtx.putImageData(outData, 0, 0)
    return out
  }

  function ensureRefractionCanvas(cssWidth, cssHeight, dpr) {
    const w = Math.max(1, Math.round(cssWidth * dpr))
    const h = Math.max(1, Math.round(cssHeight * dpr))
    if (refractionCanvas && refractionCanvasWidth === w && refractionCanvasHeight === h) return

    refractionCanvas = document.createElement('canvas')
    refractionCanvas.width = w
    refractionCanvas.height = h
    refractionCtx = refractionCanvas.getContext('2d')
    refractionCtx.scale(dpr, dpr)
    refractionCanvasWidth = w
    refractionCanvasHeight = h
  }

  /**
   * Redraws the WHOLE refraction grid together, in one frame, using one
   * shared `time` value for every cell — this coherence is required, not
   * optional: the grid samples `sceneCanvas`, which has fast-moving rain
   * lines in it, so every cell MUST capture the same instant of that moving
   * source. (A prior attempt spread this redraw across multiple frames by
   * staggering which cells update when, to avoid a periodic performance
   * spike — that broke this exact guarantee: neighboring cells ended up
   * sampling the animated scene at different real moments, which showed up
   * as a visible grid of seams/mesh lines everywhere adjacent cells'
   * captured rain-line positions no longer matched. Reverted.) Called only
   * every REFRACTION_UPDATE_EVERY_N_FRAMES — its result persists and keeps
   * being composited every frame in between (see `update`), so it never
   * disappears/reappears between redraws.
   */
  function drawRefraction(sceneCanvas, cssWidth, cssHeight, dpr, time) {
    if (!sceneCanvas || !sceneCanvas.width || !sceneCanvas.height) return
    ensureRefractionCanvas(cssWidth, cssHeight, dpr)

    const ctx = refractionCtx
    ctx.clearRect(0, 0, cssWidth, cssHeight)

    const cols = Math.ceil(cssWidth / REFRACTION_GRID_PX)
    const rows = Math.ceil(cssHeight / REFRACTION_GRID_PX)

    ctx.save()
    ctx.globalAlpha = REFRACTION_OPACITY
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const cssX = col * REFRACTION_GRID_PX
        const cssY = row * REFRACTION_GRID_PX
        const dx = Math.sin(time * REFRACTION_SPEED + cssY * 0.05) * REFRACTION_AMPLITUDE_PX
        const dy = Math.cos(time * REFRACTION_SPEED + cssX * 0.05) * REFRACTION_AMPLITUDE_PX

        // sceneCanvas is device-pixel sized; ctx here is already dpr-scaled
        // to CSS-pixel space, so source coords need the dpr factor and
        // destination coords don't.
        ctx.drawImage(
          sceneCanvas,
          cssX * dpr,
          cssY * dpr,
          REFRACTION_GRID_PX * dpr,
          REFRACTION_GRID_PX * dpr,
          cssX + dx,
          cssY + dy,
          REFRACTION_GRID_PX,
          REFRACTION_GRID_PX,
        )
      }
    }
    ctx.restore()
  }

  /** Draws one frame of all glass effects into `ctx`, clipped to the glass opening. `ctx` should already be dpr-scaled CSS-pixel space, matching the rest of this app's canvases. */
  function update(ctx, sceneCanvas, cssWidth, cssHeight, dpr, time) {
    if (!maskCanvas) return
    frameCounter++

    // Refresh the cached refraction pattern only periodically...
    if (frameCounter % REFRACTION_UPDATE_EVERY_N_FRAMES === 0) {
      drawRefraction(sceneCanvas, cssWidth, cssHeight, dpr, time)
    }

    ctx.clearRect(0, 0, cssWidth, cssHeight)

    // ...but composite its last-drawn result every single frame regardless —
    // this is what keeps it visible continuously instead of blinking on/off
    // between refresh frames (the previous bug: it was only ever drawn on
    // refresh frames, and this clearRect wiped it clean on every OTHER frame).
    if (refractionCanvas) {
      ctx.drawImage(refractionCanvas, 0, 0, cssWidth, cssHeight)
    }

    ctx.fillStyle = TINT_COLOR
    ctx.fillRect(0, 0, cssWidth, cssHeight)

    if (vignetteCanvas) {
      ctx.drawImage(vignetteCanvas, 0, 0, cssWidth, cssHeight)
    }

    // Clip everything drawn above to the actual glass opening — this is
    // what keeps these effects off the opaque stone-frame area.
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(maskCanvas, 0, 0, cssWidth, cssHeight)
    ctx.globalCompositeOperation = 'source-over'
  }

  return { buildMask, update }
}
