// DB-free tests for lib/keyboard-viewport.ts — when Review's pinned SAVE
// SHOW steps aside for a software keyboard, and how far sheets lift.
//
// Run via:
//   npx ts-node --transpile-only -P scripts/tsconfig.json scripts/test-keyboard-viewport.ts

import { nextKeyboardState, isTextEntry, NO_KEYBOARD, SOFTWARE_KEYBOARD_MIN_PX, type KeyboardState, type ViewportSample } from '../lib/keyboard-viewport'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: string) {
  if (cond) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}

// iPhone-like portrait: 390 × 844 window.
const P = (o: Partial<ViewportSample> = {}): ViewportSample => ({ layoutWidth: 390, layoutHeight: 844, vvHeight: 844, vvOffsetTop: 0, vvScale: 1, editableFocused: false, ...o })
const run = (...samples: ViewportSample[]): KeyboardState => samples.reduce(nextKeyboardState, NO_KEYBOARD)
const show = (k: KeyboardState) => JSON.stringify(k)

// No keyboard
check('at rest: closed, no inset', (k => !k.open && k.inset === 0)(run(P())))
check('small at-rest difference (WebKit emulation, 17 px): closed', !run(P({ vvHeight: 827 })).open)
check('small difference with a field focused: closed (lifts the sheet 17 px only)', (k => !k.open && k.inset === 17)(run(P(), P({ vvHeight: 827, editableFocused: true }))))
check('pinch zoom 1.5×, no field: closed, no inset', (k => !k.open && k.inset === 0)(run(P(), P({ vvHeight: 844 / 1.5, vvOffsetTop: 120, vvScale: 1.5 }))), show(run(P(), P({ vvHeight: 844 / 1.5, vvOffsetTop: 120, vvScale: 1.5 }))))
check('pinch zoom 3× with a field focused: closed (zoom is not a keyboard)', !run(P(), P({ vvHeight: 844 / 3, vvOffsetTop: 300, vvScale: 3, editableFocused: true })).open)
check('a big shrink with nothing focused: not opened', !run(P(), P({ vvHeight: 500 })).open)

// Software keyboard
const kb = run(P(), P({ editableFocused: true }), P({ vvHeight: 508, editableFocused: true }))
check('software keyboard (336 px) with a field focused: open', kb.open, show(kb))
check('… and the sheet lifts by the covered height', kb.inset === 336, String(kb.inset))
check('keyboard scrolled the visual viewport: inset still the uncovered bottom', run(P(), P({ vvHeight: 508, vvOffsetTop: 40, editableFocused: true })).inset === 296)
check('keyboard while zoomed in (2×): open, no lift (a fixed sheet is not lifted mid-zoom)', (k => k.open && k.inset === 0)(run(P(), P({ vvHeight: 254, vvScale: 2, editableFocused: true }))))
check(`threshold: ${SOFTWARE_KEYBOARD_MIN_PX - 1} px shrink stays closed`, !run(P(), P({ vvHeight: 844 - (SOFTWARE_KEYBOARD_MIN_PX - 1), editableFocused: true })).open)
check(`threshold: ${SOFTWARE_KEYBOARD_MIN_PX} px shrink opens`, run(P(), P({ vvHeight: 844 - SOFTWARE_KEYBOARD_MIN_PX, editableFocused: true })).open)

// Hardware keyboard / focus without a keyboard
check('field focused, no shrink (hardware keyboard): closed, no inset', (k => !k.open && k.inset === 0)(run(P(), P({ editableFocused: true }))))
check('hardware keyboard shortcut bar (55 px): closed, sheet lifts 55', (k => !k.open && k.inset === 55)(run(P(), P({ vvHeight: 789, editableFocused: true }))))

// Dismissal and closing
const dismissed = run(P(), P({ vvHeight: 508, editableFocused: true }), P({ vvHeight: 844, editableFocused: true }))
check('keyboard dismissed while focus stays: closed, no inset', !dismissed.open && dismissed.inset === 0, show(dismissed))
const closing = run(P(), P({ vvHeight: 508, editableFocused: true }), P({ vvHeight: 508, editableFocused: false }))
check('sheet closed, keyboard still sliding down (focus gone, still shrunk): stays open', closing.open, show(closing))
check('… then closed once the area is back', !nextKeyboardState(closing, P()).open)
check('… inset held while still covered, so nothing jumps', closing.inset === 336)

// Orientation
const L = (o: Partial<ViewportSample> = {}) => P({ layoutWidth: 844, layoutHeight: 390, vvHeight: 390, ...o })
const rotated = run(P(), P({ vvHeight: 508, editableFocused: true }), L({ vvHeight: 390, editableFocused: true }))
check('rotate to landscape: baseline follows the new width', rotated.baseline?.width === 844 && rotated.baseline?.height === 390, show(rotated))
check('landscape keyboard (200 px) opens', run(L(), L({ vvHeight: 190, editableFocused: true })).open)
check('landscape: a 55 px shortcut bar stays closed', !run(L(), L({ vvHeight: 335, editableFocused: true })).open)
check('rotating with the keyboard already open keeps the window height as baseline (opens)', run(P(), L({ vvHeight: 190, editableFocused: true })).open)
check('rotation never carries "open" from the old orientation', !run(P(), P({ vvHeight: 508, editableFocused: true }), L({ vvHeight: 380, editableFocused: false })).open)

// A WebView that resizes the window with the keyboard (not the app today):
const resized = run(P(), P({ layoutHeight: 508, vvHeight: 508, editableFocused: true }))
check('window resized by the keyboard: open (baseline kept), nothing to lift', resized.open && resized.inset === 0, show(resized))

// isTextEntry (DOM-free stand-ins)
const el = (tag: string, extra: Record<string, unknown> = {}) => ({ tagName: tag, ...extra }) as unknown as Element
check('text input', isTextEntry(el('INPUT', { type: 'text' })))
check('search input', isTextEntry(el('INPUT', { type: 'search' })))
check('input with no type', isTextEntry(el('INPUT', { type: '' })))
check('file input is not text entry', !isTextEntry(el('INPUT', { type: 'file' })))
check('checkbox is not text entry', !isTextEntry(el('INPUT', { type: 'checkbox' })))
check('read-only input is not text entry', !isTextEntry(el('INPUT', { type: 'text', readOnly: true })))
check('disabled input is not text entry', !isTextEntry(el('INPUT', { type: 'text', disabled: true })))
check('textarea', isTextEntry(el('TEXTAREA')))
check('contenteditable', isTextEntry(el('DIV', { isContentEditable: true })))
check('button is not text entry', !isTextEntry(el('BUTTON')))
check('nothing focused', !isTextEntry(null))

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
