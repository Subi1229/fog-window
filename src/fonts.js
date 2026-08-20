// Custom @font-face declarations live in styles.css. Shared here so every
// HUD module applying one of these fonts uses the exact same stack —
// including fallbacks for the (rare) case the custom file fails to load.

// Title + subtitle only.
export const TITLE_FONT = "'New Icon Script', 'Cormorant Garamond', Georgia, serif"

// Everything else in the HUD: buttons, scene switcher, instructions panel.
export const BODY_FONT = "'Marginal', Georgia, cursive"

// Marginal has no numeral glyphs (0-9 render as tofu/fallback boxes) — used
// only for the digit characters in the scene switcher ("Scene 1 / Scene 2 /
// Scene 3"), never for "Scene" or the "/" separators, which stay in
// BODY_FONT. Georgia was already in the project's font stacks before the
// custom fonts were introduced (it's TITLE_FONT's fallback), and its serif
// numerals sit well next to a script/display face without clashing.
export const NUMERAL_FONT = "Georgia, 'Times New Roman', serif"
