/** Background tabs do not need to keep polling operator progress endpoints. */
export function isPageHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}
