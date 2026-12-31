// G14 (owner decision W186): the single keys of the Decisions page (A, 1-9, C, J, K, and Z) act only while the decision list or the open
// decision has focus. Focus is "in the region" when the focused element is inside it. A click on plain text of the region leaves the page
// body focused (a paragraph cannot take focus), so the last pointer press counts too: until focus or a press goes somewhere else.
const REGION = '.dc-l, .dc-pane';
let pressedIn = false;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => void (pressedIn = e.target instanceof Element && !!e.target.closest(REGION)), true);
  document.addEventListener('focusin', (e) => {
    if (e.target instanceof Element && e.target !== document.body && !e.target.closest(REGION)) pressedIn = false;
  }, true);
}
/** True when a key pressed now (its target is `t`) is meant for the decision list or the open decision. */
export function inDecisionRegion(t: EventTarget | null): boolean {
  if (t instanceof Element && t !== document.body && t !== document.documentElement) return !!t.closest(REGION);
  return pressedIn;
}
