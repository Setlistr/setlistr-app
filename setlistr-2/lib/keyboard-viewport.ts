// Is a software keyboard covering the page, and how far should a bottom sheet
// lift to stay above what covers it? Read from the visual viewport.
//
// Review used "any gap between the window and the visual viewport" for both,
// so anything that shrinks the visual viewport without a keyboard hid the
// pinned SAVE SHOW: pinch zoom (the visual viewport is the window divided by
// the zoom) and small at-rest differences (WebKit's iPhone emulation reports
// 17 px). Here the two questions are separate:
//
// - open (SAVE SHOW steps aside): a text field has focus AND the visible
//   area, measured at the current zoom, is at least SOFTWARE_KEYBOARD_MIN_PX
//   shorter than this orientation's tallest unobstructed height (its
//   baseline). Once open, it stays open until the area grows back past the
//   threshold, so a keyboard still sliding down after its field lost focus
//   (a sheet closing) doesn't flash the bar behind it. A focused field with
//   no shrink (a hardware keyboard, or the keyboard dismissed while focus
//   stays) is not a keyboard.
// - inset (how far a sheet lifts): with a text field focused at normal zoom,
//   the part of the window below the visual viewport, whatever covers it (a
//   software keyboard, or a hardware keyboard's shortcut bar), so the
//   focused field and the sheet's controls stay visible. Zero otherwise.
//
// The baseline is per orientation (window width): the tallest visible height
// seen at that width, and never less than the window's own height (iOS
// Safari and the app's WebView keep the window's height when the keyboard
// opens; only the visual viewport shrinks).

// Between the largest non-keyboard shrink and the smallest software keyboard
// (see docs in the PR): at-rest emulation differences (17 px), browser
// toolbar changes and a hardware keyboard's shortcut bar stay below it; an
// iPhone software keyboard (landscape included) is well above it.
export const SOFTWARE_KEYBOARD_MIN_PX = 120

export type ViewportSample = {
  layoutWidth: number      // window.innerWidth
  layoutHeight: number     // window.innerHeight
  vvHeight: number         // visualViewport.height (CSS px at the current zoom)
  vvOffsetTop: number      // visualViewport.offsetTop
  vvScale: number          // visualViewport.scale
  editableFocused: boolean // a text field has focus (isTextEntry)
}

export type KeyboardState = {
  baseline: { width: number; height: number } | null
  open: boolean
  inset: number
}

export const NO_KEYBOARD: KeyboardState = { baseline: null, open: false, inset: 0 }

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])

// Text entry that raises a software keyboard: text-like inputs, textareas and
// contenteditable elements (Review uses text inputs only; the others are
// covered so a later field can't slip past).
export function isTextEntry(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement
    return !NON_TEXT_INPUTS.has((input.type || 'text').toLowerCase()) && !input.readOnly && !input.disabled
  }
  return (el as HTMLElement).isContentEditable === true
}

export function nextKeyboardState(prev: KeyboardState, s: ViewportSample): KeyboardState {
  const scale = s.vvScale > 0 ? s.vvScale : 1
  // The visible height in unzoomed CSS px: zooming in shrinks vvHeight by the
  // zoom factor, which says nothing about a keyboard.
  const visible = s.vvHeight * scale
  const sameOrientation = !!prev.baseline && Math.abs(prev.baseline.width - s.layoutWidth) < 1
  const height = Math.max(sameOrientation ? prev.baseline!.height : 0, s.layoutHeight, visible)
  const shrink = height - visible
  const tall = shrink >= SOFTWARE_KEYBOARD_MIN_PX
  // A new orientation starts closed: the old orientation's keyboard state
  // says nothing about this one until a field and a shrink say so.
  const open = tall && (s.editableFocused || (sameOrientation && prev.open))
  const unzoomed = Math.abs(scale - 1) < 0.01
  const inset = (s.editableFocused || open) && unzoomed
    ? Math.max(0, Math.round(s.layoutHeight - s.vvHeight - s.vvOffsetTop))
    : 0
  return { baseline: { width: s.layoutWidth, height }, open, inset }
}
