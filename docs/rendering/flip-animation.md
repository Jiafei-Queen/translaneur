# Translation-only flip animation

When **Display** is set to **Translation only** and **Flip animation** is enabled (on by default), translated text transitions into place — and back to the original when restoring — through a staggered left-to-right vertical roller-flip wave (`Hello` ↔ `你好`), without showing per-block loading spinner rings.

## Implementation

- **Settings (`lib/storage.ts`, `entrypoints/options/App.tsx`)**: Stored as `settings.flipAnimation` (default `true`). Changes in `browser.storage.local` are picked up live by `entrypoints/inject.ts`.
- **Animation module (`lib/flip-animation.ts`)**:
  - Runs only on **Translation only** text blocks after translation returns. Bilingual mode and attribute hints (`placeholder`) are unaffected.
  - **Single-breakable atom tokenization (`tokenizeForFlip`, `splitIntoFlipUnits`)**:
    - Each changed `Text` node is temporarily swapped with an inline `<span class="imp-translate-flip">` group containing `<span class="imp-translate-flip-unit">` atoms: Latin/ASCII words stay whole while CJK scripts split per character (keeping opening/closing punctuation attached to its neighbor), separated by real spaces or `<wbr>`.
    - Because no `inline-block` span holds a multi-character CJK brick or multi-word English chunk, line wrapping around narrow columns and floated images matches unwrapped plain text identically, preventing any post-animation reflow jump.
    - Leading/trailing run whitespace transitions to the target's whitespace as the first/last atom settles.
  - **Staggered direct roller-flip motion**:
    - Units cascade left to right across the block (up to 55 ms stagger, total wave span capped at 520 ms and quantized to 20 ms slices for long paragraphs), driven by a single next-event timer per block.
    - Each unit runs a 2-phase direct flip (360 ms per unit) combining `rotateX`, `translateY`, and `opacity`:
      1. `0 → 140 ms`: source rolls upward and fades out (`ease-in`)
      2. `140 → 360 ms`: translation rolls in from below and settles (`cubic-bezier(0.22, 1, 0.36, 1)`)
    - When the final unit finishes, each group is atomically replaced back with its original `Text` node holding the final translation.
  - **No loading rings**: In **Translation only** mode with **Flip animation** enabled, `injectLoading` is skipped (and clicking retry clears the error chip without showing a spinner) so source text stays clean until it flips.
  - **Restore-to-original flip**: Stopping translation (`Show Original`) passes `{ animateRestore: true }` to `clearTranslations`, flipping visible blocks from translation back to original while offscreen blocks restore immediately. Stylesheet removal (`removeStyles`) waits for `onAllFlipAnimationsDone` unless translation restarts first, and `startTranslation` cancels any in-flight restore flip before re-extracting.
  - **Skips automatically** for offscreen blocks and unchanged runs.
- **Observer & teardown safety (`lib/render.ts`, `lib/dom.ts`, `entrypoints/inject.ts`)**:
  - `swapTextNodes` records `{ orig, written }` and `data-imp-text` is updated to the final translated source before the animation replaces each `Text` node with its temporary group.
  - Every animation DOM batch invokes `discardSelfMutations()` so `MutationObserver` ignores animation ticks.
  - If the page replaces or detaches an animating group mid-flight, cleanup leaves the page's new DOM untouched.
  - `clearTranslations` and `flushRecheck` call `cancelFlipAnimations` first, putting untouched original `Text` nodes back at `written` so `restoreTextNodes` always restores the true original text.
