export const FLIP_CLASS = 'imp-translate-flip'
export const FLIP_UNIT_CLASS = 'imp-translate-flip-unit'
export const FLIP_OUT_CLASS = 'imp-translate-flip-out'
export const FLIP_SETTLE_CLASS = 'imp-translate-flip-settle'
export const ANIMATING_ATTR = 'data-imp-animating'

// Per-unit roller-flip timing (ms):
// 0 -> 140ms: original tilts upward and fades out
// 140 -> 360ms: translation rolls in from below and settles softly
export const FLIP_OUT_MS = 140
export const FLIP_SETTLE_MS = 220
export const FLIP_UNIT_TOTAL_MS = FLIP_OUT_MS + FLIP_SETTLE_MS

const MAX_STAGGER_MS = 55
const TARGET_WAVE_SPAN_MS = 520
const WAVE_QUANTUM_MS = 20

// Wide CJK / fullwidth code points that break per character in normal text flow.
const WIDE_CHAR_RE =
  /[\u1100-\u115F\u2E80-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/

// Opening punctuation stays attached to the following atom (never orphaned at line end).
const OPENING_PUNCT_RE = /^[([{"'‘“（《「『【〔〈]$/

// Closing / sentence punctuation stays attached to the preceding atom (never orphaned at line start).
const CLOSING_PUNCT_RE = /^[)\]}"'’”）》」』】〕〉，。、；：！？.,!?;:\-—…]$/

export const FLIP_STYLES_TEXT = `
    @keyframes imp-flip-out {
      from {
        transform: perspective(600px) translateY(0) rotateX(0deg);
        opacity: 1;
      }
      to {
        transform: perspective(600px) translateY(-35%) rotateX(75deg);
        opacity: 0;
      }
    }
    @keyframes imp-flip-settle {
      from {
        transform: perspective(600px) translateY(38%) rotateX(-75deg);
        opacity: 0;
      }
      to {
        transform: perspective(600px) translateY(0) rotateX(0deg);
        opacity: 1;
      }
    }
    .${FLIP_CLASS} {
      display: inline;
    }
    .${FLIP_UNIT_CLASS} {
      display: inline-block;
      max-width: 100%;
      transform-origin: center center;
      backface-visibility: hidden;
    }
    .${FLIP_OUT_CLASS} {
      will-change: transform, opacity;
      animation: imp-flip-out ${FLIP_OUT_MS}ms ease-in forwards;
    }
    .${FLIP_SETTLE_CLASS} {
      will-change: transform, opacity;
      animation: imp-flip-settle ${FLIP_SETTLE_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
  `

export interface FlipRunPair {
  node: Text
  from: string
  to: string
}

export interface FlipAnimationOptions {
  /** Called right after each DOM write so MutationObserver can discard it. */
  onDomMutate?: () => void
  /** Override viewport visibility check (for tests). */
  ignoreViewport?: boolean
}

export interface FlipAtom {
  text: string
  spaceAfter: boolean
}

export interface FlipUnitSpec {
  from: string
  to: string
  spaceAfterFrom: boolean
  spaceAfterTo: boolean
}

interface TrackedUnit {
  span: HTMLSpanElement
  group: HTMLSpanElement
  spaceNode: Text | null
  from: string
  to: string
  spaceAfterTo: boolean
  /** Edge whitespace nodes updated when the first/last unit of a run settles. */
  leadNode: Text | null
  leadTo: string
  trailNode: Text | null
  trailTo: string
  delay: number
}

interface TrackedRun {
  node: Text
  to: string
  group: HTMLSpanElement
  aborted: boolean
}

type PhaseKind = 'out' | 'settle'

interface ScheduledEvent {
  at: number
  unit: TrackedUnit
  kind: PhaseKind
}

interface ActiveFlip {
  element: HTMLElement
  runs: TrackedRun[]
  events: ScheduledEvent[]
  nextEventIdx: number
  doneAt: number
  elapsed: number
  timer: ReturnType<typeof setTimeout> | null
  onDomMutate?: () => void
}

const activeFlips = new Map<Element, ActiveFlip>()
const idleCallbacks = new Set<() => void>()

function notifyIfIdle(): void {
  if (activeFlips.size > 0 || idleCallbacks.size === 0) return
  const cbs = Array.from(idleCallbacks)
  idleCallbacks.clear()
  for (const cb of cbs) cb()
}

export function hasActiveFlipAnimations(): boolean {
  return activeFlips.size > 0
}

export function onAllFlipAnimationsDone(cb: () => void): void {
  if (activeFlips.size === 0) {
    cb()
    return
  }
  idleCallbacks.add(cb)
}

/**
 * Tokenizes `text` into single-breakable atoms matching normal browser line
 * wrapping: Latin/ASCII words stay whole, while CJK scripts split per
 * character with opening/closing punctuation attached to its neighbor.
 */
export function tokenizeForFlip(text: string): FlipAtom[] {
  const trimmed = text.trim()
  if (!trimmed) return []

  const words = trimmed.split(/\s+/)
  const atoms: FlipAtom[] = []

  for (let w = 0; w < words.length; w++) {
    const word = words[w]!
    const hasSpaceAfter = w < words.length - 1
    const chars = Array.from(word)

    if (!chars.some((ch) => WIDE_CHAR_RE.test(ch))) {
      atoms.push({ text: word, spaceAfter: hasSpaceAfter })
      continue
    }

    const wordAtoms: string[] = []
    let pendingOpen = ''
    let i = 0
    while (i < chars.length) {
      const ch = chars[i]!
      if (OPENING_PUNCT_RE.test(ch)) {
        pendingOpen += ch
        i++
        continue
      }
      if (CLOSING_PUNCT_RE.test(ch)) {
        if (pendingOpen) {
          wordAtoms.push(pendingOpen + ch)
          pendingOpen = ''
        } else if (wordAtoms.length > 0) {
          wordAtoms[wordAtoms.length - 1] += ch
        } else {
          wordAtoms.push(ch)
        }
        i++
        continue
      }
      if (WIDE_CHAR_RE.test(ch)) {
        wordAtoms.push(pendingOpen + ch)
        pendingOpen = ''
        i++
        continue
      }
      // Contiguous non-CJK run (numbers, Latin segments like "2004", "Frances").
      let seg = pendingOpen
      pendingOpen = ''
      while (
        i < chars.length &&
        !WIDE_CHAR_RE.test(chars[i]!) &&
        !OPENING_PUNCT_RE.test(chars[i]!) &&
        !CLOSING_PUNCT_RE.test(chars[i]!)
      ) {
        seg += chars[i]!
        i++
      }
      if (seg) wordAtoms.push(seg)
    }
    if (pendingOpen) {
      if (wordAtoms.length > 0) wordAtoms[wordAtoms.length - 1] += pendingOpen
      else wordAtoms.push(pendingOpen)
    }

    for (let k = 0; k < wordAtoms.length; k++) {
      atoms.push({
        text: wordAtoms[k]!,
        spaceAfter: k === wordAtoms.length - 1 && hasSpaceAfter,
      })
    }
  }

  return atoms
}

function splitWordEvenly(word: string, count: number): FlipAtom[] {
  const chars = Array.from(word)
  const n = Math.max(1, Math.min(count, chars.length))
  const out: FlipAtom[] = []
  for (let i = 0; i < n; i++) {
    const start = Math.floor((i * chars.length) / n)
    const end = Math.floor(((i + 1) * chars.length) / n)
    out.push({ text: chars.slice(start, end).join(''), spaceAfter: false })
  }
  return out
}

function distributeToSlots(atoms: FlipAtom[], slotCount: number): (FlipAtom | null)[] {
  const slots: (FlipAtom | null)[] = new Array(slotCount).fill(null)
  if (atoms.length === 0) return slots
  if (atoms.length === 1) {
    slots[0] = atoms[0]!
    return slots
  }
  for (let i = 0; i < atoms.length; i++) {
    const idx = Math.round((i * (slotCount - 1)) / (atoms.length - 1))
    slots[idx] = atoms[i]!
  }
  return slots
}

/**
 * Pairs `fromCore` and `toCore` into single-breakable flip units so neither
 * source nor settled translation forms multi-word or multi-CJK inline-block
 * bricks that force artificial line breaks and jump on unwrap.
 */
export function splitIntoFlipUnits(fromCore: string, toCore: string): FlipUnitSpec[] {
  const fromAtoms = tokenizeForFlip(fromCore)
  const toAtoms = tokenizeForFlip(toCore)
  if (fromAtoms.length === 0 && toAtoms.length === 0) return []

  // Single short word -> multiple atoms (e.g. "Hello" -> "你好"): slice the
  // single word so every slot ripples smoothly from real source characters.
  const effectiveFrom =
    fromAtoms.length === 1 &&
    !fromAtoms[0]!.spaceAfter &&
    toAtoms.length > 1 &&
    Array.from(fromAtoms[0]!.text).length >= toAtoms.length
      ? splitWordEvenly(fromAtoms[0]!.text, toAtoms.length)
      : fromAtoms

  const slotCount = Math.max(effectiveFrom.length, toAtoms.length)
  const fromSlots =
    effectiveFrom.length === slotCount
      ? effectiveFrom
      : distributeToSlots(effectiveFrom, slotCount)
  const toSlots =
    toAtoms.length === slotCount ? toAtoms : distributeToSlots(toAtoms, slotCount)

  const units: FlipUnitSpec[] = []
  for (let i = 0; i < slotCount; i++) {
    const f = fromSlots[i]
    const t = toSlots[i]
    units.push({
      from: f?.text ?? '',
      to: t?.text ?? '',
      spaceAfterFrom: f?.spaceAfter ?? false,
      spaceAfterTo: t?.spaceAfter ?? false,
    })
  }
  return units
}

export function computeUnitDelayMs(index: number, unitCount: number): number {
  if (unitCount <= 1) return 0
  const span = Math.min(TARGET_WAVE_SPAN_MS, (unitCount - 1) * MAX_STAGGER_MS)
  const raw = (index * span) / (unitCount - 1)
  // Quantize dense waves into 20ms slices so long paragraphs run in ~26 smooth
  // batches instead of hundreds of individual timers.
  if (span / (unitCount - 1) < WAVE_QUANTUM_MS) {
    return Math.round(raw / WAVE_QUANTUM_MS) * WAVE_QUANTUM_MS
  }
  return Math.round(raw)
}

export function isElementInViewport(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  return (
    rect.bottom > 0 &&
    rect.top < window.innerHeight &&
    rect.right > 0 &&
    rect.left < window.innerWidth
  )
}

function isInsideScope(el: Node, scope: ParentNode): boolean {
  let current: Node | null = el
  while (current) {
    if (current === scope) return true
    if (current.parentNode) {
      current = current.parentNode
    } else if (current instanceof ShadowRoot) {
      current = current.host
    } else {
      return false
    }
  }
  return false
}

function cleanupActiveFlip(active: ActiveFlip): void {
  if (active.timer !== null) {
    clearTimeout(active.timer)
    active.timer = null
  }
  activeFlips.delete(active.element)

  for (const run of active.runs) {
    if (run.aborted) continue
    const parent = run.group.parentNode
    if (!parent || !run.group.isConnected) {
      run.aborted = true
      continue
    }
    run.node.data = run.to
    parent.replaceChild(run.node, run.group)
  }

  active.element.removeAttribute(ANIMATING_ATTR)
  active.onDomMutate?.()
  notifyIfIdle()
}

export function isFlipAnimating(element: Element): boolean {
  return activeFlips.has(element)
}

/**
 * Cancels active flip animations (all, or those within `root`), restoring each
 * untouched original Text node with its final translated text and removing all
 * temporary wrappers so teardown/recheck see a clean DOM.
 */
export function cancelFlipAnimations(root?: ParentNode): void {
  const toCancel: ActiveFlip[] = []
  for (const active of activeFlips.values()) {
    if (!root || isInsideScope(active.element, root)) {
      toCancel.push(active)
    }
  }
  for (const active of toCancel) {
    cleanupActiveFlip(active)
  }
}

function applyUnitPhase(unit: TrackedUnit, kind: PhaseKind): void {
  if (!unit.group.isConnected) return
  const cl = unit.span.classList
  cl.remove(FLIP_OUT_CLASS, FLIP_SETTLE_CLASS)
  if (kind === 'out') {
    cl.add(FLIP_OUT_CLASS)
  } else {
    if (unit.to) {
      unit.span.style.display = ''
      unit.span.textContent = unit.to
      cl.add(FLIP_SETTLE_CLASS)
    } else {
      unit.span.textContent = ''
      unit.span.style.display = 'none'
    }
    if (unit.spaceNode) {
      unit.spaceNode.data = unit.spaceAfterTo ? ' ' : ''
    }
    if (unit.leadNode) {
      unit.leadNode.data = unit.leadTo
    }
    if (unit.trailNode) {
      unit.trailNode.data = unit.trailTo
    }
  }
}

function scheduleNextBatch(active: ActiveFlip): void {
  const nextAt =
    active.nextEventIdx < active.events.length
      ? active.events[active.nextEventIdx]!.at
      : active.doneAt
  const wait = Math.max(0, nextAt - active.elapsed)

  active.timer = setTimeout(() => {
    active.timer = null
    if (activeFlips.get(active.element) !== active) return
    active.elapsed = nextAt

    if (active.nextEventIdx >= active.events.length) {
      cleanupActiveFlip(active)
      return
    }

    const cutoff = nextAt + 4
    let mutated = false
    while (
      active.nextEventIdx < active.events.length &&
      active.events[active.nextEventIdx]!.at <= cutoff
    ) {
      const ev = active.events[active.nextEventIdx++]!
      applyUnitPhase(ev.unit, ev.kind)
      mutated = true
    }
    if (mutated) active.onDomMutate?.()

    scheduleNextBatch(active)
  }, wait)
}

function splitEdgeWhitespace(text: string): { lead: string; core: string; trail: string } {
  const leadLen = text.length - text.trimStart().length
  const trailLen = text.length - text.trimEnd().length
  return {
    lead: text.slice(0, leadLen),
    core: text.trim(),
    trail: trailLen > 0 ? text.slice(text.length - trailLen) : '',
  }
}

/**
 * Plays a staggered left-to-right vertical roller-flip wave across `element`'s
 * changed runs in translation-only mode, flipping each breakable atom directly
 * from source to translation so settled layout matches unwrapped text with no
 * post-animation jump.
 */
export function startFlipAnimation(
  element: HTMLElement,
  pairs: FlipRunPair[],
  opts?: FlipAnimationOptions,
): boolean {
  if (!element.isConnected) return false

  const changed = pairs.filter((p) => p.node.isConnected && p.from !== p.to)
  if (changed.length === 0) return false

  const existing = activeFlips.get(element)
  if (existing) cleanupActiveFlip(existing)

  if (!opts?.ignoreViewport && !isElementInViewport(element)) return false

  const doc = element.ownerDocument
  const runs: TrackedRun[] = []
  const units: TrackedUnit[] = []

  for (const { node, from, to } of changed) {
    const parent = node.parentNode
    if (!parent) continue

    const fromEdges = splitEdgeWhitespace(from)
    const toEdges = splitEdgeWhitespace(to)
    const specs = splitIntoFlipUnits(fromEdges.core, toEdges.core)
    if (specs.length === 0) continue

    const group = doc.createElement('span')
    group.className = FLIP_CLASS
    group.setAttribute('translate', 'no')

    let leadNode: Text | null = null
    if (fromEdges.lead || toEdges.lead) {
      leadNode = doc.createTextNode(fromEdges.lead)
      group.appendChild(leadNode)
    }

    const runUnits: TrackedUnit[] = []
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!
      const span = doc.createElement('span')
      span.className = FLIP_UNIT_CLASS
      if (spec.from) {
        span.textContent = spec.from
      } else {
        span.style.display = 'none'
      }
      group.appendChild(span)

      let spaceNode: Text | null = null
      if (spec.spaceAfterFrom || spec.spaceAfterTo) {
        spaceNode = doc.createTextNode(spec.spaceAfterFrom ? ' ' : '')
        group.appendChild(spaceNode)
      } else if (i < specs.length - 1) {
        // Zero-width break opportunity so adjacent CJK inline-block spans wrap
        // identically to plain text around narrow columns and floated images.
        group.appendChild(doc.createElement('wbr'))
      }

      runUnits.push({
        span,
        group,
        spaceNode,
        from: spec.from,
        to: spec.to,
        spaceAfterTo: spec.spaceAfterTo,
        leadNode: i === 0 ? leadNode : null,
        leadTo: toEdges.lead,
        trailNode: null,
        trailTo: toEdges.trail,
        delay: 0,
      })
    }

    let trailNode: Text | null = null
    if (fromEdges.trail || toEdges.trail) {
      trailNode = doc.createTextNode(fromEdges.trail)
      group.appendChild(trailNode)
      runUnits[runUnits.length - 1]!.trailNode = trailNode
    }

    parent.replaceChild(group, node)
    runs.push({ node, to, group, aborted: false })
    units.push(...runUnits)
  }

  if (runs.length === 0 || units.length === 0) return false

  const events: ScheduledEvent[] = []
  let maxFinishAt = 0
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!
    const d = computeUnitDelayMs(i, units.length)
    unit.delay = d
    if (unit.from) {
      events.push(
        { at: d, unit, kind: 'out' },
        { at: d + FLIP_OUT_MS, unit, kind: 'settle' },
      )
      maxFinishAt = Math.max(
        maxFinishAt,
        unit.to ? d + FLIP_UNIT_TOTAL_MS : d + FLIP_OUT_MS,
      )
    } else if (unit.to) {
      // Slot only exists in target: roll straight in at the wave front.
      events.push({ at: d + FLIP_OUT_MS, unit, kind: 'settle' })
      maxFinishAt = Math.max(maxFinishAt, d + FLIP_UNIT_TOTAL_MS)
    }
  }
  events.sort((a, b) => a.at - b.at)

  element.setAttribute(ANIMATING_ATTR, '')

  const active: ActiveFlip = {
    element,
    runs,
    events,
    nextEventIdx: 0,
    doneAt: maxFinishAt,
    elapsed: 0,
    timer: null,
    onDomMutate: opts?.onDomMutate,
  }
  activeFlips.set(element, active)

  while (
    active.nextEventIdx < active.events.length &&
    active.events[active.nextEventIdx]!.at === 0
  ) {
    const ev = active.events[active.nextEventIdx++]!
    applyUnitPhase(ev.unit, ev.kind)
  }
  opts?.onDomMutate?.()

  scheduleNextBatch(active)
  return true
}
