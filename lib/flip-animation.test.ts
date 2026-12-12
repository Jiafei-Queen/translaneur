import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ANIMATING_ATTR,
  FLIP_CLASS,
  FLIP_OUT_CLASS,
  FLIP_OUT_MS,
  FLIP_SETTLE_CLASS,
  FLIP_UNIT_CLASS,
  FLIP_UNIT_TOTAL_MS,
  cancelFlipAnimations,
  computeUnitDelayMs,
  hasActiveFlipAnimations,
  isFlipAnimating,
  onAllFlipAnimationsDone,
  splitIntoFlipUnits,
  startFlipAnimation,
  tokenizeForFlip,
} from './flip-animation'
import { replaceWithError, replaceWithTranslation } from './render'
import { buildMarkedSource } from './align'
import {
  clearTranslations,
  extractBlocks,
  markTranslated,
  swapTextNodes,
  type TranslatableBlock,
} from './dom'

describe('flip-animation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    cancelFlipAnimations()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  describe('tokenizeForFlip', () => {
    it('splits CJK into per-character atoms while keeping punctuation and numbers attached', () => {
      expect(tokenizeForFlip('2004年大西洋飓风季期间，').map((a) => a.text)).toEqual([
        '2004', '年', '大', '西', '洋', '飓', '风', '季', '期', '间，',
      ])
      expect(tokenizeForFlip('萨菲尔-辛普森').map((a) => a.text)).toEqual([
        '萨', '菲', '尔-', '辛', '普', '森',
      ])
      expect(tokenizeForFlip('最大持续风速达每小时 145 英里 (230 公里)。')).toEqual([
        { text: '最', spaceAfter: false },
        { text: '大', spaceAfter: false },
        { text: '持', spaceAfter: false },
        { text: '续', spaceAfter: false },
        { text: '风', spaceAfter: false },
        { text: '速', spaceAfter: false },
        { text: '达', spaceAfter: false },
        { text: '每', spaceAfter: false },
        { text: '小', spaceAfter: false },
        { text: '时', spaceAfter: true },
        { text: '145', spaceAfter: true },
        { text: '英', spaceAfter: false },
        { text: '里', spaceAfter: true },
        { text: '(230', spaceAfter: true },
        { text: '公', spaceAfter: false },
        { text: '里)。', spaceAfter: false },
      ])
    })

    it('keeps English words intact with spaceAfter flags', () => {
      expect(tokenizeForFlip('Welcome to Wikipedia')).toEqual([
        { text: 'Welcome', spaceAfter: true },
        { text: 'to', spaceAfter: true },
        { text: 'Wikipedia', spaceAfter: false },
      ])
    })
  })

  describe('splitIntoFlipUnits', () => {
    it('slices a single short word into matching units', () => {
      const units = splitIntoFlipUnits('Hello', '你好')
      expect(units.map((u) => u.from)).toEqual(['He', 'llo'])
      expect(units.map((u) => u.to)).toEqual(['你', '好'])
    })

    it('keeps each English word and each CJK char as single breakable atoms', () => {
      const units = splitIntoFlipUnits('Welcome back', '欢迎回来')
      expect(units.map((u) => u.to)).toEqual(['欢', '迎', '回', '来'])
      expect(units.filter((u) => u.from !== '').map((u) => u.from)).toEqual([
        'Welcome',
        'back',
      ])
    })

    it('preserves real word spaces when translating CJK to multi-word English', () => {
      const units = splitIntoFlipUnits('测试主页', 'This is a test page')
      expect(units.map((u) => u.to)).toEqual(['This', 'is', 'a', 'test', 'page'])
      expect(units.slice(0, -1).every((u) => u.spaceAfterTo)).toBe(true)
      expect(units[units.length - 1]!.spaceAfterTo).toBe(false)
    })
  })

  describe('staggered direct roller-flip wave lifecycle', () => {
    it('staggers units from left to right directly from source to translation and unwraps', () => {
      document.body.innerHTML = '<p>Hello</p>'
      const p = document.querySelector('p') as HTMLElement
      const textNode = p.firstChild as Text
      swapTextNodes([textNode], ['你好'])

      const onDomMutate = vi.fn()
      const started = startFlipAnimation(
        p,
        [{ node: textNode, from: 'Hello', to: '你好' }],
        { onDomMutate, ignoreViewport: true },
      )
      expect(started).toBe(true)
      expect(isFlipAnimating(p)).toBe(true)
      expect(p.hasAttribute(ANIMATING_ATTR)).toBe(true)

      const units = Array.from(p.querySelectorAll(`span.${FLIP_UNIT_CLASS}`))
      expect(units.length).toBe(2)

      // At t=0: unit 0 starts flipping out; unit 1 stays calm.
      expect(units[0]!.textContent).toBe('He')
      expect(units[0]!.classList.contains(FLIP_OUT_CLASS)).toBe(true)
      expect(units[1]!.textContent).toBe('llo')
      expect(units[1]!.classList.contains(FLIP_OUT_CLASS)).toBe(false)

      // After stagger delay: unit 1 starts flipping out.
      const stagger = computeUnitDelayMs(1, 2)
      vi.advanceTimersByTime(stagger)
      expect(units[1]!.classList.contains(FLIP_OUT_CLASS)).toBe(true)

      // At t=FLIP_OUT_MS: unit 0 flips directly into '你' while unit 1 is still flipping out.
      vi.advanceTimersByTime(FLIP_OUT_MS - stagger)
      expect(units[0]!.classList.contains(FLIP_SETTLE_CLASS)).toBe(true)
      expect(units[0]!.textContent).toBe('你')
      expect(units[1]!.textContent).toBe('llo')

      // After stagger more: unit 1 flips directly into '好'.
      vi.advanceTimersByTime(stagger)
      expect(units[1]!.classList.contains(FLIP_SETTLE_CLASS)).toBe(true)
      expect(units[1]!.textContent).toBe('好')

      // After full wave duration: group unwraps and original Text node returns.
      vi.advanceTimersByTime(FLIP_UNIT_TOTAL_MS)
      expect(isFlipAnimating(p)).toBe(false)
      expect(p.hasAttribute(ANIMATING_ATTR)).toBe(false)
      expect(p.querySelector(`.${FLIP_CLASS}`)).toBeNull()
      expect(p.firstChild).toBe(textNode)
      expect(p.textContent).toBe('你好')
      expect(onDomMutate).toHaveBeenCalled()
    })

    it('produces zero layout height jump on unwrap in a narrow column with floated image and inline links', () => {
      // Mirrors Wikipedia Main Page's "From today's featured article" shape:
      // narrow column with a floated left image and inline <a> links.
      document.body.innerHTML = `
        <div style="width: 300px; font: 14px/1.6 sans-serif;">
          <div style="float: left; width: 120px; height: 140px; margin-right: 10px;"></div>
          <p id="target"><a href="/a">Hurricane Frances</a> was a destructive <a href="/b">Cape Verde hurricane</a> that struck portions of the Southeastern United States and the Bahamas during the <a href="/c">2004 Atlantic hurricane season</a>.</p>
        </div>
      `
      const p = document.querySelector('#target') as HTMLElement
      const blocks: TranslatableBlock[] = [
        {
          element: p,
          text: buildMarkedSource([
            'Hurricane Frances',
            ' was a destructive ',
            'Cape Verde hurricane',
            ' that struck portions of the Southeastern United States and the Bahamas during the ',
            '2004 Atlantic hurricane season',
            '.',
          ]),
        },
      ]

      replaceWithTranslation(
        blocks,
        [
          '⟦1⟧2004年大西洋飓风季期间，⟦2⟧飓风弗朗西斯 (Frances) 是一场破坏力极强的⟦3⟧佛得角飓风⟦4⟧，袭击了美国东南部部分地区和巴哈马群岛⟦5⟧。它于8月25日形成⟦6⟧。',
        ],
        { renderMode: 'translation-only', flipAnimation: true },
      )

      expect(isFlipAnimating(p)).toBe(true)

      // Advance until every unit has settled its final text, just BEFORE unwrap.
      vi.advanceTimersByTime(520 + FLIP_OUT_MS + 10)
      expect(isFlipAnimating(p)).toBe(true)
      const heightBeforeUnwrap = p.getBoundingClientRect().height
      const textBeforeUnwrap = p.textContent

      // Advance to unwrap.
      vi.advanceTimersByTime(FLIP_UNIT_TOTAL_MS)
      expect(isFlipAnimating(p)).toBe(false)
      expect(p.querySelector(`.${FLIP_CLASS}`)).toBeNull()

      const heightAfterUnwrap = p.getBoundingClientRect().height
      expect(p.textContent).toBe(textBeforeUnwrap)
      expect(heightBeforeUnwrap).toBe(heightAfterUnwrap)
    })

    it('cascades across inline links preserving href and settles cleanly', () => {
      document.body.innerHTML = '<p>Click <a href="/x">here</a> now</p>'
      const p = document.querySelector('p') as HTMLElement
      const blocks: TranslatableBlock[] = [
        { element: p, text: buildMarkedSource(['Click ', 'here', ' now']) },
      ]

      replaceWithTranslation(blocks, ['⟦1⟧点击⟦2⟧这里⟦3⟧立刻'], {
        renderMode: 'translation-only',
        flipAnimation: true,
      })

      expect(isFlipAnimating(p)).toBe(true)
      const a = p.querySelector('a')!
      expect(a.getAttribute('href')).toBe('/x')
      expect(p.querySelectorAll(`span.${FLIP_CLASS}`).length).toBe(3)
      expect(p.getAttribute('data-imp-text')).toBe('⟦1⟧点击⟦2⟧这里⟦3⟧立刻')

      vi.advanceTimersByTime(1000)
      expect(isFlipAnimating(p)).toBe(false)
      expect(p.querySelector(`span.${FLIP_CLASS}`)).toBeNull()
      expect(a.textContent).toBe('这里')
      expect(p.textContent).toBe('点击这里立刻')
    })

    it('restores true original text when clearTranslations runs mid-animation', () => {
      document.body.innerHTML = '<p>Hello</p>'
      const p = document.querySelector('p') as HTMLElement
      markTranslated(p)
      const blocks: TranslatableBlock[] = [
        { element: p, text: buildMarkedSource(['Hello']) },
      ]

      replaceWithTranslation(blocks, ['你好'], {
        renderMode: 'translation-only',
        flipAnimation: true,
      })

      vi.advanceTimersByTime(FLIP_OUT_MS + 10)
      expect(p.textContent).toBe('你llo')

      clearTranslations(document.body)

      expect(isFlipAnimating(p)).toBe(false)
      expect(p.querySelector(`span.${FLIP_CLASS}`)).toBeNull()
      expect(p.textContent).toBe('Hello')

      vi.advanceTimersByTime(1000)
      expect(p.textContent).toBe('Hello')
    })

    it('does not clobber the DOM if the page replaces the subtree mid-animation', () => {
      document.body.innerHTML = '<p>Hello</p>'
      const p = document.querySelector('p') as HTMLElement
      const textNode = p.firstChild as Text
      swapTextNodes([textNode], ['你好'])

      startFlipAnimation(
        p,
        [{ node: textNode, from: 'Hello', to: '你好' }],
        { ignoreViewport: true },
      )

      vi.advanceTimersByTime(FLIP_OUT_MS)
      p.textContent = 'Updated by page'

      vi.advanceTimersByTime(1000)
      expect(isFlipAnimating(p)).toBe(false)
      expect(p.textContent).toBe('Updated by page')
    })

    it('skips animation for offscreen blocks and settles immediately', () => {
      document.body.innerHTML = '<div style="margin-top: 5000px"><p>Offscreen</p></div>'
      const p = document.querySelector('p') as HTMLElement
      const blocks: TranslatableBlock[] = [
        { element: p, text: buildMarkedSource(['Offscreen']) },
      ]

      replaceWithTranslation(blocks, ['屏外文本'], {
        renderMode: 'translation-only',
        flipAnimation: true,
      })

      expect(isFlipAnimating(p)).toBe(false)
      expect(p.querySelector(`span.${FLIP_CLASS}`)).toBeNull()
      expect(p.textContent).toBe('屏外文本')
    })

    it('does not animate bilingual mode even when flipAnimation is true', () => {
      document.body.innerHTML =
        '<p>Hello<font class="imp-translate-result imp-translate-loading"></font></p>'
      const p = document.querySelector('p') as HTMLElement
      const blocks: TranslatableBlock[] = [
        { element: p, text: buildMarkedSource(['Hello']) },
      ]

      replaceWithTranslation(blocks, ['你好'], {
        renderMode: 'bilingual',
        flipAnimation: true,
      })

      expect(isFlipAnimating(p)).toBe(false)
      expect(p.querySelector(`.${FLIP_CLASS}`)).toBeNull()
      expect(p.querySelector('.imp-translate-result')?.textContent).toBe('你好')
    })

    it('animates and cleanly restores blocks inside a ShadowRoot', () => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const shadow = host.attachShadow({ mode: 'open' })
      shadow.innerHTML = '<p>Hello</p>'
      const p = shadow.querySelector('p') as HTMLElement
      markTranslated(p)
      const blocks: TranslatableBlock[] = [
        { element: p, text: buildMarkedSource(['Hello']) },
      ]

      replaceWithTranslation(blocks, ['你好'], {
        renderMode: 'translation-only',
        flipAnimation: true,
      })

      expect(isFlipAnimating(p)).toBe(true)
      vi.advanceTimersByTime(FLIP_OUT_MS)
      expect(p.textContent).toBe('你llo')

      clearTranslations(document.body)
      expect(isFlipAnimating(p)).toBe(false)
      expect(p.textContent).toBe('Hello')
    })

    it('animates visible blocks back to original when animateRestore is enabled and notifies idle callbacks', () => {
      document.body.innerHTML = `
        <p id="vis">Hello</p>
        <div style="margin-top: 5000px"><p id="off">Offscreen</p></div>
      `
      const vis = document.querySelector('#vis') as HTMLElement
      const off = document.querySelector('#off') as HTMLElement
      markTranslated(vis)
      markTranslated(off)
      const blocks: TranslatableBlock[] = [
        { element: vis, text: buildMarkedSource(['Hello']) },
        { element: off, text: buildMarkedSource(['Offscreen']) },
      ]

      replaceWithTranslation(blocks, ['你好', '屏外文本'], {
        renderMode: 'translation-only',
        flipAnimation: false,
      })
      expect(vis.textContent).toBe('你好')
      expect(off.textContent).toBe('屏外文本')

      clearTranslations(document.body, { animateRestore: true })

      // Offscreen block restores immediately without animation.
      expect(isFlipAnimating(off)).toBe(false)
      expect(off.textContent).toBe('Offscreen')

      // Visible block starts flipping from translation back to original.
      expect(isFlipAnimating(vis)).toBe(true)
      expect(hasActiveFlipAnimations()).toBe(true)
      expect(vis.hasAttribute('data-imp-translated')).toBe(false)
      expect(vis.textContent).toBe('你好')

      const onIdle = vi.fn()
      onAllFlipAnimationsDone(onIdle)
      expect(onIdle).not.toHaveBeenCalled()

      // At FLIP_OUT_MS: unit 0 has flipped into 'Hello' while unit 1 ('好') is mid-flip-out.
      vi.advanceTimersByTime(FLIP_OUT_MS)
      expect(vis.textContent).toBe('Hello好')

      vi.advanceTimersByTime(computeUnitDelayMs(1, 2) + FLIP_UNIT_TOTAL_MS)
      expect(isFlipAnimating(vis)).toBe(false)
      expect(hasActiveFlipAnimations()).toBe(false)
      expect(vis.querySelector(`.${FLIP_CLASS}`)).toBeNull()
      expect(vis.textContent).toBe('Hello')
      expect(onIdle).toHaveBeenCalledTimes(1)
    })

    it('animates restore cleanly for blocks unwrapped from data-imp-wrap', () => {
      document.body.innerHTML = '<div id="box">Hello<br><br>World</div>'
      const box = document.querySelector('#box') as HTMLElement
      const blocks = extractBlocks(box)
      expect(blocks.length).toBe(2)
      for (const b of blocks) markTranslated(b.element)

      replaceWithTranslation(blocks, ['你好', '世界'], {
        renderMode: 'translation-only',
        flipAnimation: false,
      })
      expect(box.textContent).toBe('你好世界')

      clearTranslations(box, { animateRestore: true })

      // data-imp-wrap <font> wrappers are already gone while flip-back runs on `box`.
      expect(box.querySelector('[data-imp-wrap]')).toBeNull()
      expect(isFlipAnimating(box)).toBe(true)

      vi.advanceTimersByTime(1000)
      expect(isFlipAnimating(box)).toBe(false)
      expect(box.querySelector(`.${FLIP_CLASS}`)).toBeNull()
      expect(box.textContent).toBe('HelloWorld')
    })

    it('cancelling a restore animation mid-flight settles immediately to original text', () => {
      document.body.innerHTML = '<p>Hello</p>'
      const p = document.querySelector('p') as HTMLElement
      markTranslated(p)
      replaceWithTranslation(
        [{ element: p, text: buildMarkedSource(['Hello']) }],
        ['你好'],
        { renderMode: 'translation-only', flipAnimation: false },
      )

      clearTranslations(document.body, { animateRestore: true })
      expect(isFlipAnimating(p)).toBe(true)

      // Simulate user toggling translation back on mid-restore.
      cancelFlipAnimations(document.body)
      expect(isFlipAnimating(p)).toBe(false)
      expect(p.querySelector(`.${FLIP_CLASS}`)).toBeNull()
      expect(p.textContent).toBe('Hello')
    })

    it('does not show a loading spinner on retry in translation-only mode when flipAnimation is enabled', () => {
      document.body.innerHTML = '<p>Hello</p>'
      const p = document.querySelector('p') as HTMLElement
      const text = buildMarkedSource(['Hello'])
      p.setAttribute('data-imp-text', text)
      const onRetry = vi.fn()

      replaceWithError([{ element: p, text }], onRetry, {
        renderMode: 'translation-only',
        flipAnimation: true,
      })

      const retryBtn = p.querySelector('.imp-translate-retry') as HTMLButtonElement | null
      expect(retryBtn).not.toBeNull()
      retryBtn!.click()

      expect(onRetry).toHaveBeenCalledTimes(1)
      expect(p.querySelector('.imp-translate-loading')).toBeNull()
      expect(p.querySelector('.imp-translate-result')).toBeNull()
    })
  })
})
