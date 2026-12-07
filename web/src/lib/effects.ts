/**
 * Button feedback: a soft ripple grows from the exact point where the pointer pressed.
 * One listener for the whole app; the circle itself is the element's ::after (see styles.css).
 */
const TARGETS = '.btn, .icon-btn, button.chip, .segmented button, .tabs button, .nav a, .menu button, .account-pick, .picker-row, .az-bar button, .side-storage'

let installed = false

export function installRipples(doc: Document = document) {
  if (installed) return
  installed = true
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  doc.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || calm?.matches) return
    const el = (e.target as Element | null)?.closest?.<HTMLElement>(TARGETS)
    if (!el || (el as HTMLButtonElement).disabled) return
    const r = el.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    const size = 2 * Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y))
    el.style.setProperty('--rx', `${x}px`)
    el.style.setProperty('--ry', `${y}px`)
    el.style.setProperty('--rd', `${size}px`)
    el.classList.remove('rippling')
    void el.offsetWidth // restarts the animation when the same button is pressed again quickly
    el.classList.add('rippling')
  }, { passive: true })
  doc.addEventListener('animationend', (e) => {
    if (e.animationName === 'ripple') (e.target as HTMLElement).classList.remove('rippling')
  })
}
