// Shared rendering helpers for both droplet systems (ambient rain droplets
// in the Rain scene, and wipe-induced drips on the fog layer). This is a
// cheap canvas approximation of refraction, not a real shader: it samples a
// magnified/offset patch of a source canvas and draws it back into a
// clipped shape, plus a soft highlight arc to sell the wet-glass look.
// Flag it back if it doesn't read as convincing — a proper approach would
// need WebGL (e.g. a lens-distortion fragment shader).
//
// Two droplet shapes:
//   drawRefractedDroplet — round, for static/pooled droplets sitting on the glass.
//   drawTeardropDroplet  — elongated with a tapering tail, for droplets actively sliding down.
// Both share the same refraction-sampling technique so they read as the
// same kind of surface, just different droplet behavior.

// No droplet here is ever bounded by a stroked line — real water droplets
// have no hard edge, so "this is a droplet" has to come entirely from soft
// directional shading (a highlight glow on the light-facing side, a soft
// shadow on the opposite side) plus the refracted fill itself fading out
// toward transparent at the boundary, rather than a crisp cutoff.
const HIGHLIGHT_ALPHA = 0.26
const SHADOW_ALPHA = 0.15

// A single reused scratch canvas for the uncached refraction/trail sampling
// paths below, instead of `document.createElement('canvas')` on every call.
// With ~300 droplets rendered per frame in the Rainy scene, allocating a
// fresh canvas (+ context) per droplet per frame was real, measurable
// per-frame garbage-collection pressure — this only exists so that cost
// goes away; it changes nothing about what gets drawn. Safe to share
// because every use is synchronous and fully consumed (drawn onward to the
// real destination) before the next call touches it — never held across
// frames or reentered.
let scratchCanvas = null
let scratchCtx = null
function getScratchCanvas(w, h) {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas')
    scratchCtx = scratchCanvas.getContext('2d')
  }
  if (scratchCanvas.width !== w || scratchCanvas.height !== h) {
    scratchCanvas.width = w
    scratchCanvas.height = h
  } else {
    scratchCtx.clearRect(0, 0, w, h)
  }
  return { canvas: scratchCanvas, ctx: scratchCtx }
}

/**
 * Samples a magnified, offset patch of sourceCanvas — read from around the
 * droplet's real on-screen position (worldX, worldY) — and draws it into
 * `targetCtx` at (localCx, localCy), which may be a different coordinate
 * space (e.g. a small local scratch/cache canvas rather than the real
 * destination directly). Its own alpha fades smoothly from fully opaque at
 * the center to fully transparent at the edge of the (rx*2, ry*2) box — the
 * actual "lens bulge + soft edge" refraction look. `targetCtx` must already
 * be transparent where this patch will land (a freshly cleared
 * scratch/cache canvas), since the destination-in fade below only ever
 * scales down its own just-drawn alpha, never anything pre-existing
 * underneath.
 */
function sampleRefractedPatch(targetCtx, sourceCanvas, worldX, worldY, localCx, localCy, rx, ry, sampleScale, sampleOffsetX, sampleOffsetY) {
  const sampleW = rx * 2 * sampleScale
  const sampleH = ry * 2 * sampleScale
  const sx = worldX - sampleW / 2 + sampleOffsetX
  const sy = worldY - sampleH / 2 + sampleOffsetY

  try {
    targetCtx.drawImage(sourceCanvas, sx, sy, sampleW, sampleH, localCx - rx, localCy - ry, rx * 2, ry * 2)
  } catch {
    // drawImage can throw on a momentarily zero-size source (e.g. mid-resize) — skip this frame's bead, harmless.
    return
  }

  const fade = targetCtx.createRadialGradient(localCx, localCy, 0, localCx, localCy, Math.max(rx, ry))
  fade.addColorStop(0, 'rgba(255, 255, 255, 1)')
  fade.addColorStop(0.4, 'rgba(255, 255, 255, 1)')
  fade.addColorStop(0.75, 'rgba(255, 255, 255, 0.55)')
  fade.addColorStop(1, 'rgba(255, 255, 255, 0)')
  targetCtx.save()
  targetCtx.globalCompositeOperation = 'destination-in'
  targetCtx.fillStyle = fade
  targetCtx.fillRect(localCx - rx * 2, localCy - ry * 2, rx * 4, ry * 4)
  targetCtx.restore()
}

/**
 * Soft, blurred highlight glow (BOTTOM) and shadow glow (TOP) — gradients,
 * never a stroked shape. Caller must have already clipped to the droplet's
 * own path. A mid gradient stop (rather than just center->edge) keeps the
 * falloff gentle instead of a visible glowing disc.
 *
 * Vertical direction reversed from the original upper-left-highlight /
 * lower-right-shadow scheme — light now sits at the bottom of each droplet,
 * shadow at the top. Only the Y offsets flip; the horizontal offset (light
 * still leaning slightly to one side rather than dead-center) is unchanged.
 */
function drawEdgeShading(ctx, x, y, rx, ry) {
  const maxR = Math.max(rx, ry)
  const boxX = x - rx * 2
  const boxY = y - ry * 2
  const boxW = rx * 4
  const boxH = ry * 4

  const hlX = x - rx * 0.35
  const hlY = y + ry * 0.45
  const hlGrad = ctx.createRadialGradient(hlX, hlY, 0, hlX, hlY, maxR * 0.8)
  hlGrad.addColorStop(0, `rgba(255, 255, 255, ${HIGHLIGHT_ALPHA})`)
  hlGrad.addColorStop(0.45, `rgba(255, 255, 255, ${HIGHLIGHT_ALPHA * 0.35})`)
  hlGrad.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = hlGrad
  ctx.fillRect(boxX, boxY, boxW, boxH)

  const shX = x + rx * 0.4
  const shY = y - ry * 0.5
  const shGrad = ctx.createRadialGradient(shX, shY, 0, shX, shY, maxR * 0.95)
  shGrad.addColorStop(0, `rgba(8, 16, 26, ${SHADOW_ALPHA})`)
  shGrad.addColorStop(0.45, `rgba(8, 16, 26, ${SHADOW_ALPHA * 0.35})`)
  shGrad.addColorStop(1, 'rgba(8, 16, 26, 0)')
  ctx.fillStyle = shGrad
  ctx.fillRect(boxX, boxY, boxW, boxH)
}

/**
 * Draws a magnified, offset sample of sourceCanvas into a bounding box
 * around (x, y) directly on destCtx, fading out at the box's edge — the
 * uncached path, used wherever the content needs to be fresh every single
 * call (sliding droplets, whose position changes every frame anyway; also
 * Night's rising bubbles, for the same reason). Uses the shared scratch
 * canvas above rather than allocating a new one per call. Exported so
 * callers that need just the refracted fill — not the full droplet look
 * (edge shading, clip shape) this file's other exports bundle in — can
 * layer their own shading/clip on top instead.
 */
export function drawRefractedFill(destCtx, sourceCanvas, x, y, rx, ry, sampleScale, sampleOffsetX, sampleOffsetY) {
  const w = Math.max(1, Math.ceil(rx * 2))
  const h = Math.max(1, Math.ceil(ry * 2))
  const { canvas: scratch, ctx: scratchCtxRef } = getScratchCanvas(w, h)
  sampleRefractedPatch(scratchCtxRef, sourceCanvas, x, y, rx, ry, rx, ry, sampleScale, sampleOffsetX, sampleOffsetY)
  destCtx.drawImage(scratch, x - rx, y - ry)
}

/**
 * Draws a round, static/pooled refracted droplet at (x, y) — magnifies a
 * patch of sourceCanvas like a lens (never a flat fill) with soft
 * highlight/shadow shading.
 *
 * If `options.cache` (a plain object the CALLER owns and persists across
 * frames — e.g. stored on the droplet's own data object) is passed, this
 * droplet's fully-rendered look (fill + shading) is drawn once into a small
 * persistent canvas stashed on that object, and only re-sampled every
 * `options.refreshEveryNFrames` frames (default 1 = every frame, same as
 * uncached). Every other frame just blits that cached canvas — a single
 * cheap drawImage, no sampling/gradients — which is the main win for a
 * static/near-stationary droplet whose background barely changes frame to
 * frame anyway. Only used where the caller opts in; the uncached path below
 * is unchanged for anything that needs a fresh look every frame.
 */
export function drawRefractedDroplet(destCtx, sourceCanvas, x, y, radius, options = {}) {
  if (!sourceCanvas || sourceCanvas.width === 0 || sourceCanvas.height === 0) return
  if (radius <= 0) return

  const { squashY = 1, sampleOffsetX = 2, sampleOffsetY = 3, sampleScale = 1.4, cache = null, refreshEveryNFrames = 1 } = options
  const rx = radius
  const ry = radius * squashY

  if (cache) {
    drawCachedRoundDroplet(destCtx, sourceCanvas, x, y, rx, ry, sampleScale, sampleOffsetX, sampleOffsetY, cache, refreshEveryNFrames)
    return
  }

  destCtx.save()
  destCtx.beginPath()
  destCtx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
  destCtx.clip()
  drawRefractedFill(destCtx, sourceCanvas, x, y, rx, ry, sampleScale, sampleOffsetX, sampleOffsetY)
  drawEdgeShading(destCtx, x, y, rx, ry)
  destCtx.restore()
}

function drawCachedRoundDroplet(destCtx, sourceCanvas, x, y, rx, ry, sampleScale, sampleOffsetX, sampleOffsetY, cache, refreshEveryNFrames) {
  const w = Math.max(1, Math.ceil(rx * 2))
  const h = Math.max(1, Math.ceil(ry * 2))
  const needsInit = !cache.canvas || cache.w !== w || cache.h !== h

  if (needsInit) {
    cache.canvas = document.createElement('canvas')
    cache.canvas.width = w
    cache.canvas.height = h
    cache.ctx = cache.canvas.getContext('2d')
    cache.w = w
    cache.h = h
    cache.frame = 0
  }

  if (needsInit || cache.frame % Math.max(1, refreshEveryNFrames) === 0) {
    const cctx = cache.ctx
    cctx.clearRect(0, 0, w, h)
    cctx.save()
    // Same ellipse clip the uncached path applies on destCtx directly — needed
    // here too, otherwise the highlight/shadow gradients (drawn as rectangles)
    // would spill into this small canvas's corners past the round droplet edge.
    cctx.beginPath()
    cctx.ellipse(rx, ry, rx, ry, 0, 0, Math.PI * 2)
    cctx.clip()
    // The sample must still read from the droplet's real on-screen (x, y)
    // in sourceCanvas — only WHERE it's drawn TO is local to this small
    // cache canvas (centered at rx, ry instead of the real x, y).
    sampleRefractedPatch(cctx, sourceCanvas, x, y, rx, ry, rx, ry, sampleScale, sampleOffsetX, sampleOffsetY)
    drawEdgeShading(cctx, rx, ry, rx, ry)
    cctx.restore()
  }

  cache.frame++
  destCtx.drawImage(cache.canvas, x - rx, y - ry)
}

// Standard bezier circle/ellipse handle-length constant — using it for both
// halves below (with different radii top vs bottom) keeps the tangent
// exactly horizontal at the top and bottom vertices and exactly vertical at
// the left/right seam, so the two halves join with no visible kink and
// neither end ever comes to an actual point.
const OVAL_BEZIER_K = 0.552

/**
 * Traces a soft, elongated oval — full round bulb at the bottom (leading
 * edge, the direction the droplet is sliding) tapering gently to a
 * slightly narrower, still fully rounded top (trailing edge). No sharp
 * point anywhere, unlike a classic teardrop shape.
 */
function traceDropletOvalPath(ctx, cx, cy, radius, tailLength) {
  const halfHeight = (radius + tailLength) / 2
  const centerY = cy + (tailLength - radius) / 2
  const topY = centerY - halfHeight
  const bottomY = centerY + halfHeight
  const topRx = radius * 0.72 // gentle narrowing toward the trailing top edge
  const bottomRx = radius // full-width rounded leading edge — the oval's widest point

  ctx.beginPath()
  ctx.moveTo(cx, topY)
  ctx.bezierCurveTo(cx + topRx * OVAL_BEZIER_K, topY, cx + bottomRx, centerY - halfHeight * OVAL_BEZIER_K, cx + bottomRx, centerY)
  ctx.bezierCurveTo(cx + bottomRx, centerY + halfHeight * OVAL_BEZIER_K, cx + bottomRx * OVAL_BEZIER_K, bottomY, cx, bottomY)
  ctx.bezierCurveTo(cx - bottomRx * OVAL_BEZIER_K, bottomY, cx - bottomRx, centerY + halfHeight * OVAL_BEZIER_K, cx - bottomRx, centerY)
  ctx.bezierCurveTo(cx - bottomRx, centerY - halfHeight * OVAL_BEZIER_K, cx - topRx * OVAL_BEZIER_K, topY, cx, topY)
  ctx.closePath()
}

/**
 * Draws a soft, elongated oval droplet for one actively sliding down the
 * glass — same refraction technique as the round droplet, just clipped to
 * the oval path above instead of a plain ellipse.
 */
export function drawTeardropDroplet(destCtx, sourceCanvas, x, y, radius, tailLength, options = {}) {
  if (!sourceCanvas || sourceCanvas.width === 0 || sourceCanvas.height === 0) return
  if (radius <= 0) return

  const { sampleOffsetX = 2, sampleOffsetY = 3, sampleScale = 1.4 } = options
  // Bounding box runs from (y - radius) at the top of the bulb to
  // (y + tailLength) at the bottom — center and half-height of THAT box,
  // not of the bulb alone, so the fill covers the whole clipped shape. The
  // oval's widest point is exactly `radius` (no bezier bow-out past it,
  // unlike the old teardrop), so the fill's half-width matches it directly.
  const boundsCenterY = y + (tailLength - radius) / 2
  const boundsHalfHeight = (radius + tailLength) / 2
  const boundsHalfWidth = radius

  destCtx.save()
  traceDropletOvalPath(destCtx, x, y, radius, tailLength)
  destCtx.clip()
  drawRefractedFill(destCtx, sourceCanvas, x, boundsCenterY, boundsHalfWidth, boundsHalfHeight, sampleScale, sampleOffsetX, sampleOffsetY)
  drawEdgeShading(destCtx, x, y, radius, radius)
  destCtx.restore()
}

/**
 * Draws a fading, tapering vertical wet trail above a sliding droplet at
 * (x, y) — refracts a narrow strip of sourceCanvas, alpha AND width both
 * tapering from `maxOpacity`/full width near the droplet to fully
 * transparent/thin at the older (upper) end.
 *
 * Built on a separate transparent-background temp canvas, then blended
 * onto destCtx with a normal source-over draw. This matters: destCtx is
 * the opaque scene canvas (repainted full-coverage every frame), and
 * `destination-out` directly on an opaque canvas doesn't fade content to
 * "background color" — it erases straight to transparent, punching a
 * literal see-through rectangular hole (which read as a bright box/bar,
 * since nothing opaque sits behind that canvas). Compositing on a
 * transparent temp canvas first, THEN blending with source-over, only ever
 * blends over existing content and never erases it.
 */
export function drawWetTrail(destCtx, sourceCanvas, x, y, trailLength, trailWidth, maxOpacity = 0.16) {
  if (!sourceCanvas || sourceCanvas.width === 0 || sourceCanvas.height === 0) return
  if (trailLength <= 1) return

  const topY = y - trailLength
  const w = Math.max(1, trailWidth)
  const h = trailLength
  const tw = Math.max(1, Math.ceil(w))
  const th = Math.max(1, Math.ceil(h))

  // Shared scratch canvas (see the note near its definition above) instead
  // of a fresh canvas per call — trails redraw every frame while a droplet
  // is sliding, so this was another per-frame allocation source.
  const { canvas: temp, ctx: tempCtx } = getScratchCanvas(tw, th)
  tempCtx.save()

  // Tapered trapezoid: full width near the droplet (bottom), narrowing to
  // ~30% width at the older/upper end — a thin streak, not a uniform bar.
  const bottomHalfWidth = w / 2
  const topHalfWidth = (w * 0.3) / 2
  const cx = tw / 2
  tempCtx.beginPath()
  tempCtx.moveTo(cx - bottomHalfWidth, h)
  tempCtx.lineTo(cx - topHalfWidth, 0)
  tempCtx.lineTo(cx + topHalfWidth, 0)
  tempCtx.lineTo(cx + bottomHalfWidth, h)
  tempCtx.closePath()
  tempCtx.clip()

  // Sample a slightly magnified, offset strip — drawing the exact same
  // region back onto itself would be a visual no-op (identical pixels
  // composited with themselves don't change), so this needs its own small
  // refraction offset to actually read as anything, same idea as the
  // droplet fills above.
  const sampleScale = 1.15
  const sampleWidth = w * 1.6 * sampleScale
  const sampleHeight = h * sampleScale
  const sampleX = x - sampleWidth / 2 + 1.2
  const sampleY = topY - (sampleHeight - h) / 2

  try {
    tempCtx.drawImage(sourceCanvas, sampleX, sampleY, sampleWidth, sampleHeight, 0, 0, tw, h)
  } catch {
    // Same guard as the droplet fills — a momentarily zero-size source is harmless to skip.
    tempCtx.restore()
    return
  }

  // Fade top (older end) -> bottom (near droplet) — safe here since temp
  // starts fully transparent, so destination-in only ever scales ITS OWN
  // alpha down, nothing is being erased from the real scene.
  const fade = tempCtx.createLinearGradient(0, 0, 0, h)
  fade.addColorStop(0, 'rgba(255, 255, 255, 0)')
  fade.addColorStop(1, `rgba(255, 255, 255, ${maxOpacity})`)
  tempCtx.globalCompositeOperation = 'destination-in'
  tempCtx.fillStyle = fade
  tempCtx.fillRect(0, 0, tw, h)
  tempCtx.restore()

  destCtx.drawImage(temp, x - tw / 2, topY)
}
