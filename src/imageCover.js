// Shared "object-fit: cover" math for canvas-drawn images — scales an image
// to fully cover a target box while preserving aspect ratio, cropping
// overflow rather than stretching. Used so a canvas-drawn background image
// and a CSS `object-fit: cover` foreground <img> (which uses the same
// standard cover algorithm natively) scale/reposition identically and stay
// aligned with each other at any viewport size.

/** Draws `img` into ctx to cover a (width, height) box centered at (0, 0) relative to the box's origin. */
export function drawImageCover(ctx, img, width, height) {
  if (!img || !img.naturalWidth || !img.naturalHeight) return

  const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight)
  const drawWidth = img.naturalWidth * scale
  const drawHeight = img.naturalHeight * scale
  const offsetX = (width - drawWidth) / 2
  const offsetY = (height - drawHeight) / 2

  ctx.drawImage(img, offsetX, offsetY, drawWidth, drawHeight)
}

/** Loads an image and resolves once it's ready to draw (or rejects on load failure). */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`))
    img.src = src
  })
}
