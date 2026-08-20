import { createNightClearSkyScene } from './scenes/nightClearSky.js'
import { createRainySkyScene } from './scenes/rainySky.js'
import { createSnowySkyScene } from './scenes/snowySky.js'
import { BODY_FONT, NUMERAL_FONT } from './fonts.js'

const SCENES = [{ create: createNightClearSkyScene }, { create: createRainySkyScene }, { create: createSnowySkyScene }]

const RESIZE_DEBOUNCE_MS = 150

let sceneCanvas = null

/** Returns the active scene's canvas element, for modules that need to sample its pixels (e.g. droplet refraction). */
export function getSceneCanvas() {
  return sceneCanvas
}

export function initScenes(onSceneChange, switcherMount) {
  const root = document.getElementById('app')
  if (!root) return

  const canvas = document.createElement('canvas')
  canvas.className = 'fixed inset-0 z-0 h-screen w-screen'
  root.appendChild(canvas)
  sceneCanvas = canvas
  const ctx = canvas.getContext('2d')

  const switcher = document.createElement('div')
  const switcherIsMounted = Boolean(switcherMount)
  switcher.className = switcherIsMounted
    ? 'flex items-center gap-3 select-none text-lg tracking-wide text-white/50'
    : 'fixed top-4 left-4 z-10 flex items-center gap-3 select-none text-lg tracking-wide text-white/50'
  // Set on the container, not each button: font-family is inherited, and
  // the buttons below have no font-family rule of their own to block it.
  switcher.style.fontFamily = BODY_FONT
  ;(switcherMount ?? root).appendChild(switcher)

  const instances = SCENES.map((scene) => scene.create(canvas))
  let activeIndex = -1

  const buttons = SCENES.map((scene, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cursor-pointer border-0 bg-transparent p-0 text-inherit transition-colors hover:text-white'
    button.addEventListener('click', () => setActive(index))

    // "Scene " stays in BODY_FONT (inherited from switcher); only the digit
    // is wrapped and re-fonted — BODY_FONT (Marginal) has no numeral glyphs,
    // so "1"/"2"/"3" would otherwise render as tofu/fallback boxes.
    button.appendChild(document.createTextNode('Scene '))
    const numeral = document.createElement('span')
    numeral.textContent = String(index + 1)
    numeral.style.fontFamily = NUMERAL_FONT
    button.appendChild(numeral)
    switcher.appendChild(button)

    if (index < SCENES.length - 1) {
      const separator = document.createElement('span')
      separator.textContent = '/'
      separator.className = 'text-white/30'
      switcher.appendChild(separator)
    }

    return button
  })

  function setActive(index) {
    if (index === activeIndex) return
    if (activeIndex !== -1) instances[activeIndex].stop()
    activeIndex = index
    instances[activeIndex].start()

    buttons.forEach((button, i) => {
      button.classList.toggle('text-white', i === index)
    })

    if (onSceneChange) onSceneChange(index)
  }

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1
    canvas.width = window.innerWidth * dpr
    canvas.height = window.innerHeight * dpr
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.scale(dpr, dpr)
  }

  resizeCanvas()

  let resizeTimeout
  window.addEventListener('resize', () => {
    resizeCanvas()
    clearTimeout(resizeTimeout)
    resizeTimeout = setTimeout(() => {
      if (activeIndex !== -1) {
        instances[activeIndex].stop()
        instances[activeIndex].start()
      }
    }, RESIZE_DEBOUNCE_MS)
  })

  setActive(0)
}
