import type { CvData } from "./cv-tool-types"
import { EMPTY_CV } from "./default-cv"
import { sanitizeCv } from "./sanitize-cv"
import { localeFromImport, type CvToolLocale } from "./cv-tool-i18n"

// The CV exists once per language, so switching HU/EN swaps the whole
// content, not only the headings. The photo does not depend on the
// language, so it is kept once here instead of inside each version: that
// avoids storing the (up to a few MB) data URL twice in localStorage.
export type CvStore = { en: CvData; hu: CvData; photoDataUrl: string | null }

// v1 held a single CV (photo included); v2 holds both languages.
export const STORAGE_KEY_V2 = "cv-tool-data-v2"
// Where an unreadable v2 record is moved instead of being overwritten.
export const STORAGE_KEY_V2_UNREADABLE = "cv-tool-data-v2-unreadable"

const withoutPhoto = (cv: CvData): CvData => ({ ...cv, photoDataUrl: null })

export const EMPTY_STORE: CvStore = { en: withoutPhoto(EMPTY_CV), hu: withoutPhoto(EMPTY_CV), photoDataUrl: null }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

// A two-language file has an "en" and a "hu" object; a single CV has neither.
export function isBilingualExport(v: unknown): v is Record<string, unknown> {
  return isRecord(v) && isRecord(v.en) && isRecord(v.hu)
}

// Everything untrusted goes through sanitizeCv, exactly like a single-CV
// import: caps, types and the photo check all apply per language version.
const photoOf = (v: unknown): string | null =>
  sanitizeCv({ photoDataUrl: isRecord(v) ? v.photoDataUrl : null }, EMPTY_CV).photoDataUrl

// `keepPhoto` is the photo to fall back to when the file carries none, so an
// import without a photo does not remove the one already in the editor.
function fromBilingual(v: Record<string, unknown>, keepPhoto: string | null = null): CvStore {
  return {
    en: withoutPhoto(sanitizeCv(v.en, EMPTY_CV)),
    hu: withoutPhoto(sanitizeCv(v.hu, EMPTY_CV)),
    photoDataUrl: photoOf(v) ?? keepPhoto,
  }
}

// The CV as the editor and the template see it: the chosen language's
// content plus the shared photo.
export const cvOf = (store: CvStore, locale: CvToolLocale): CvData => ({ ...store[locale], photoDataUrl: store.photoDataUrl })

// An edit made in the editor: the content goes into the chosen language, the
// photo into the shared slot (so a photo change shows in both languages).
export const withEdit = (store: CvStore, locale: CvToolLocale, next: CvData): CvStore => ({
  ...store,
  [locale]: withoutPhoto(next),
  photoDataUrl: next.photoDataUrl,
})

// Restores what is in the browser: the two-language record if there is one,
// otherwise the old single CV is moved into the language that was selected
// when it was written, so nothing a user typed before this version is lost.
// Never throws: a corrupt two-language record falls through to the old one
// instead of discarding it, and the caller learns that a stored record was
// unusable (`unreadableV2`) so it can set it aside instead of overwriting it.
export function loadStore(
  rawV2: string | null,
  rawV1: string | null,
  locale: CvToolLocale,
): { store: CvStore; unreadableV2: boolean } {
  let unreadableV2 = false
  if (rawV2) {
    try {
      const parsed: unknown = JSON.parse(rawV2)
      if (isBilingualExport(parsed)) return { store: fromBilingual(parsed), unreadableV2 }
    } catch {
      // fall through to the old record below
    }
    unreadableV2 = true
  }
  if (rawV1) {
    try {
      const single = sanitizeCv(JSON.parse(rawV1), EMPTY_CV)
      return { store: { ...EMPTY_STORE, [locale]: withoutPhoto(single), photoDataUrl: single.photoDataUrl }, unreadableV2 }
    } catch {
      // unreadable old record: start blank
    }
  }
  return { store: EMPTY_STORE, unreadableV2 }
}

// The export file: both languages, the language that was shown, and the photo
// once. Older exports (a single CV, with or without a language) still import.
export const exportOf = (store: CvStore, locale: CvToolLocale) => ({
  locale,
  en: store.en,
  hu: store.hu,
  photoDataUrl: store.photoDataUrl,
})

// Applies a parsed import. A two-language file replaces both versions. A
// single CV goes into the language it declares (or the one currently shown
// when it declares none) and leaves the other language untouched; the photo
// is only replaced if the file actually has one.
export function importCv(
  store: CvStore,
  parsed: unknown,
  currentLocale: CvToolLocale,
): { store: CvStore; locale: CvToolLocale } {
  const declared = localeFromImport(parsed)
  if (isBilingualExport(parsed)) {
    return { store: fromBilingual(parsed, store.photoDataUrl), locale: declared ?? currentLocale }
  }
  const target = declared ?? currentLocale
  const single = sanitizeCv(parsed, EMPTY_CV)
  return {
    store: { ...store, [target]: withoutPhoto(single), photoDataUrl: single.photoDataUrl ?? store.photoDataUrl },
    locale: target,
  }
}
