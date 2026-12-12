import { DEFAULT_TOGGLE_HOTKEY, DEFAULT_RETRANSLATE_HOTKEY } from './hotkey'
import { DEFAULT_SYSTEM_PROMPT } from './prompt'

export type TranslationProvider = 'microsoft' | 'google' | 'openai' | 'imp'

export type RenderMode = 'bilingual' | 'translation-only'

export interface ImpProvider {
  apiKey: string
  baseUrl: string
  model: string
}

export interface OpenAIConfig {
  apiKey: string
  baseUrl: string
  model: string
  systemPrompt: string
  /**
   * Merged into the chat/completions request body verbatim. The shape of any
   * key here is provider-specific - check the endpoint's own docs.
   */
  extraBody: Record<string, unknown>
  /** Requests per second this client may issue. 0 = no client-side cap. */
  maxRequestsPerSecond: number
  /** Texts per request. 0 falls back to the provider's built-in batch cap. */
  maxTextsPerRequest: number
  /** Characters per request. 0 falls back to the provider's built-in cap. */
  maxCharsPerRequest: number
}


export interface Settings {
  provider: TranslationProvider
  targetLang: string
  renderMode: RenderMode
  openai: OpenAIConfig
  imp?: ImpProvider // filled in automatically by the connect flow
  developerMode: boolean
  customRules: string
  debugMode: boolean
  // WebExtension shortcut string for the toggle command ('Alt+T'), or ''
  // meaning "off". This is the extension's record of intent; the browser's
  // real binding is read from browser.commands.getAll() and can differ on
  // Chrome, which refuses to let extensions assign shortcuts.
  toggleHotkey: string
  // Same, for the re-translate command ('Alt+R').
  retranslateHotkey: string
  // Source→target term pairs, one "source = target" per line, `!` comments.
  // Stored as text rather than a parsed list so the options page can hold a
  // half-typed line and keep the user's caret position; see lib/glossary.ts.
  // OpenAI reads it as prompt instructions, Google as sentinels in the text;
  // Microsoft and Imp Credits cannot use it. See docs/glossary.md.
  glossary: string
  // Translate the title alongside the page body. On by default. It follows
  // the surface: the browser tab title on the web (lib/title.ts), the mail
  // subject quote block on Thunderbird (lib/mail-subject.ts). Takes effect the
  // next time a page starts translating. See docs/mail-subject.md.
  translateTitle: boolean
  // Whether the selection-translation bubble stays anchored to the selected
  // text while the page scrolls. When on it keeps a fixed relative offset
  // (even after the user drags it); when off it sits where it is placed.
  // See docs/menus.md.
  selectionBubbleFollow: boolean
  // Whether Translation only mode plays a vertical flip animation when
  // replacing original text with the translation. On by default.
  // See docs/rendering/flip-animation.md.
  flipAnimation: boolean
}

const DEFAULT_SETTINGS: Settings = {
  provider: 'google',
  targetLang: navigator.language.split('-')[0] || 'zh',
  renderMode: 'bilingual',
  developerMode: false,
  debugMode: false,
  customRules: '',
  toggleHotkey: DEFAULT_TOGGLE_HOTKEY,
  retranslateHotkey: DEFAULT_RETRANSLATE_HOTKEY,
  glossary: '',
  translateTitle: true,
  selectionBubbleFollow: true,
  flipAnimation: true,
  openai: {
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6-luna',
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    extraBody: { temperature: 0, reasoning: { effort: 'none' } },
    maxRequestsPerSecond: 5,
    maxTextsPerRequest: 8,
    maxCharsPerRequest: 4096,
  },
}

// Versions ≤0.0.51 stored a full URL (".../v1/chat/completions") under
// openai.endpoint; baseUrl replaced it and /chat/completions is now appended
// at request time. Returns the input object unchanged when no legacy key.
function migrateLegacyEndpoint(raw: Partial<Settings>): Partial<Settings> {
  const openai = raw.openai as
    | (OpenAIConfig & { endpoint?: string })
    | undefined
  if (!openai || openai.endpoint === undefined) return raw
  const { endpoint, ...rest } = openai
  const baseUrl =
    rest.baseUrl ??
    endpoint.replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '')
  return { ...raw, openai: { ...rest, baseUrl } }
}

// Versions ≤0.2.1 stored the toggle's shortcut as `hotkey`, before the
// re-translate command gave the setting a second member and a name that says
// which command it belongs to. The value is the user's own binding, so it
// moves across rather than being dropped; the old key is removed so it cannot
// be read back as a second source of truth.
function migrateLegacyHotkey(raw: Partial<Settings>): Partial<Settings> {
  const { hotkey, ...rest } = raw as Partial<Settings> & { hotkey?: string }
  if (hotkey === undefined) return raw
  return { ...rest, toggleHotkey: rest.toggleHotkey ?? hotkey }
}

// A shallow spread would let a stored `openai` object replace the default one
// wholesale, leaving every field it predates undefined. Nested merge is what
// makes adding a field to OpenAIConfig safe.
function mergeWithDefaults(raw: Partial<Settings>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    openai: { ...DEFAULT_SETTINGS.openai, ...(raw.openai ?? {}) },
  }
}

let cachedSettings: Settings | null = null

// Every upgrade step, applied in order. Each returns its input unchanged when
// it had nothing to do, which is what lets getSettings() below skip the
// write-back for settings that are already current.
function migrate(raw: Partial<Settings>): Partial<Settings> {
  return migrateLegacyHotkey(migrateLegacyEndpoint(raw))
}

/**
 * Synchronous read of the last settings seen by getSettings/saveSettings.
 * Batching needs the limits without awaiting storage. Never mutate the result.
 */
export function peekSettings(): Settings {
  return (
    cachedSettings ?? {
      ...DEFAULT_SETTINGS,
      openai: { ...DEFAULT_SETTINGS.openai },
    }
  )
}


export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get('settings')
  if (!stored.settings) return (cachedSettings = mergeWithDefaults({}))
  const raw = stored.settings as Partial<Settings>
  const migrated = migrate(raw)
  if (migrated !== raw) await browser.storage.local.set({ settings: migrated })
  return (cachedSettings = mergeWithDefaults(migrated))
}

export async function saveSettings(
  settings: Partial<Settings>,
): Promise<Settings> {
  const stored = await browser.storage.local.get('settings')
  const raw = migrate((stored.settings ?? {}) as Partial<Settings>)
  const merged = { ...raw, ...settings }
  await browser.storage.local.set({ settings: merged })
  return (cachedSettings = mergeWithDefaults(merged))
}
