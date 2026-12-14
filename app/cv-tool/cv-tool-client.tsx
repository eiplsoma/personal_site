"use client"

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import Link from "next/link"
import { CvEditorForm } from "./_components/cv-editor-form"
import { CvTemplate } from "./_components/cv-template"
import { sampleCvFor } from "./_components/default-cv"
import { EMPTY_STORE, STORAGE_KEY_V2, STORAGE_KEY_V2_UNREADABLE, cvOf, exportOf, importCv, loadStore, withEdit, type CvStore } from "./_components/cv-store"
import {
  extractTranslatable,
  applyTranslatable,
  buildTranslationPrompt,
  looksLikeFullCvData,
  looksLikeTranslatablePayload,
  type TranslatablePayload,
} from "./_components/translate-payload"
import { STORAGE_KEY, type CvData } from "./_components/cv-tool-types"
import { CV_TOOL_LOCALE_KEY, cvToolStrings, type CvToolLocale } from "./_components/cv-tool-i18n"
import "./cv-tool.css"

// How far short of the container's bottom edge the last child sits (negative
// = comfortable slack, positive = actually overflowing the fixed A4 page).
// getBoundingClientRect() reflects the on-screen preview scale (see
// previewScale below) while clientHeight doesn't, so the rect-based distance
// has to be normalized back to natural units before comparing the two.
function measureOverflow(container: Element | null, scale: number): number {
  if (!container || !container.lastElementChild) return 0
  const top = container.getBoundingClientRect().top
  const bottom = container.lastElementChild.getBoundingClientRect().bottom
  return Math.round((bottom - top) / scale - (container as HTMLElement).clientHeight)
}

// Facebook/Messenger (FBAN, FBAV, FB_IAB, FBIOS), Instagram, Snapchat, TikTok,
// LinkedIn and Line in-app browsers, plus any Android WebView ("; wv)").
const IN_APP_BROWSER = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Snapchat|TikTok|BytedanceWebview|LinkedInApp|Line\/|; wv\)/i

const subscribeNever = () => () => {}
const readInApp = () => IN_APP_BROWSER.test(navigator.userAgent)

export function CvToolClient() {
  const [store, setStore] = useState<CvStore>(EMPTY_STORE)
  const [locale, setLocale] = useState<CvToolLocale>("en")
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState("")
  const [mobileView, setMobileView] = useState<"editor" | "preview">("editor")
  const [overflowPx, setOverflowPx] = useState(0)
  // In-app browsers (Messenger, Facebook, Instagram, other Android WebViews)
  // cannot save downloaded files or open the print dialog, so Export PDF and
  // Export JSON silently do nothing there. The user agent is read through
  // useSyncExternalStore: false on the server and during hydration, the real
  // value afterwards, so server and client markup always match.
  const inApp = useSyncExternalStore(subscribeNever, readInApp, () => false)
  // The A4 preview is a fixed 210mm wide - this shrinks it to fit narrower
  // panes (e.g. a 13" laptop) instead of forcing a horizontal scrollbar.
  const [previewScale, setPreviewScale] = useState(1)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const strings = cvToolStrings[locale].toolbar
  const sample = sampleCvFor(locale)
  // Each language has its own CV; the editor and the template work on the one
  // for the chosen language, so switching HU/EN switches the whole content.
  const cv = useMemo(() => cvOf(store, locale), [store, locale])
  const setCv = (next: CvData) => setStore((s) => withEdit(s, locale, next))
  // Which language "Copy for AI translation" translated from and into, so the
  // pasted result goes to exactly that version even if the language is
  // switched in between.
  const aiPlanRef = useRef<{ from: CvToolLocale; to: CvToolLocale } | null>(null)
  // The latest store/language for callbacks that run later (a file read
  // finishing), so they never act on what was current when they started.
  const storeRef = useRef(store)
  const localeRef = useRef(locale)
  // Set when the stored CV could not be read or set aside safely: saving is
  // then suspended so the stored records are never overwritten, while the CV
  // can still be edited and exported from memory.
  const persistBlockedRef = useRef(false)
  useEffect(() => {
    storeRef.current = store
    localeRef.current = locale
  }, [store, locale])

  useEffect(() => {
    let initialLocale: CvToolLocale = "en"
    try {
      const savedLocale = localStorage.getItem(CV_TOOL_LOCALE_KEY)
      if (savedLocale === "en" || savedLocale === "hu") initialLocale = savedLocale
      // localStorage is only readable client-side, so hydrating from it has
      // to happen in an effect - there's no render-time alternative here.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLocale(initialLocale)

      const rawV2 = localStorage.getItem(STORAGE_KEY_V2)
      const loadedStore = loadStore(rawV2, localStorage.getItem(STORAGE_KEY), initialLocale)
      setStore(loadedStore.store)
      // An unusable record is set aside, never silently overwritten. If it
      // cannot be set aside (storage full), saving is suspended instead, so
      // neither it nor an older readable record is lost.
      if (loadedStore.unreadableV2 && rawV2) {
        try {
          localStorage.setItem(STORAGE_KEY_V2_UNREADABLE, rawV2)
        } catch {
          persistBlockedRef.current = true
        }
      }
    } catch {
      // inaccessible storage - start blank and do not write over whatever is there
      persistBlockedRef.current = true
    }
    setLoaded(true)
  }, [])

  useEffect(() => {
    if (!loaded) return
    try {
      localStorage.setItem(CV_TOOL_LOCALE_KEY, locale)
    } catch {
      // browser storage unavailable - locale just won't persist across visits
    }
  }, [locale, loaded])

  useEffect(() => {
    if (!loaded) return
    if (persistBlockedRef.current) {
      setStatus(cvToolStrings[localeRef.current].toolbar.saveError)
      return
    }
    try {
      const raw = JSON.stringify(store)
      try {
        localStorage.setItem(STORAGE_KEY_V2, raw)
      } catch (error) {
        // While migrating, the old record and the new one together can exceed
        // the browser's storage quota. Free the old record, and put it back if
        // the new one still does not fit, so a CV is never lost to a failed save.
        const oldRaw = localStorage.getItem(STORAGE_KEY)
        if (!oldRaw) throw error
        localStorage.removeItem(STORAGE_KEY)
        try {
          localStorage.setItem(STORAGE_KEY_V2, raw)
        } catch (retryError) {
          try {
            localStorage.setItem(STORAGE_KEY, oldRaw)
          } catch {
            // nothing more can be done here
          }
          throw retryError
        }
      }
      // The old single-CV record has been carried into the new one, so drop it
      // rather than keeping a second copy of the photo in browser storage.
      localStorage.removeItem(STORAGE_KEY)
      // Status reflects the outcome of the write above (success/timestamp or
      // the catch below) - it can't be computed at render time.
      setStatus(`${cvToolStrings[localeRef.current].toolbar.savedPrefix}${new Date().toLocaleTimeString()}`)
    } catch {
      setStatus(cvToolStrings[localeRef.current].toolbar.saveError)
    }
  }, [store, loaded])

  useEffect(() => {
    if (!loaded) return
    const container = previewRef.current
    if (!container) return

    const measure = () => {
      const main = container.querySelector(".cv-main")
      const sidebar = container.querySelector(".cv-sidebar")
      setOverflowPx(Math.max(measureOverflow(main, previewScale), measureOverflow(sidebar, previewScale), 0))
    }

    // Fonts/images can still be settling right after a render; re-measure
    // on the next frame as well as immediately.
    measure()
    const raf = requestAnimationFrame(measure)
    return () => cancelAnimationFrame(raf)
  }, [cv, loaded, previewScale, mobileView])

  useEffect(() => {
    if (!loaded) return
    const pane = previewRef.current
    if (!pane) return

    const computeScale = () => {
      const cvPage = pane.querySelector(".cv-page") as HTMLElement | null
      if (!cvPage || !cvPage.offsetWidth) return
      const style = getComputedStyle(pane)
      const available = pane.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      setPreviewScale(Math.min(1, available / cvPage.offsetWidth))
    }

    computeScale()
    const observer = new ResizeObserver(computeScale)
    observer.observe(pane)
    // On mobile the preview pane is display:none while the "editor" tab is
    // active, so it has zero size and computeScale's own guard above skips
    // it - switching to "preview" makes it visible again, but that alone
    // doesn't guarantee a fresh resize observation lands before the next
    // paint. Force one re-measure on the frame after the tab switch, once
    // the display:none -> block change has actually been laid out.
    if (mobileView === "preview") {
      const raf = requestAnimationFrame(computeScale)
      return () => {
        cancelAnimationFrame(raf)
        observer.disconnect()
      }
    }
    return () => observer.disconnect()
  }, [loaded, mobileView])

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(exportOf(store, locale), null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${cv.name.replace(/\s+/g, "-").toLowerCase() || "cv"}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleImportClick = () => fileInputRef.current?.click()

  const handleImportFile = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed: unknown = JSON.parse(reader.result as string)
        // The file is read asynchronously: use the latest state, not the one
        // captured when the file was chosen.
        const result = importCv(storeRef.current, parsed, localeRef.current)
        setStore(result.store)
        setLocale(result.locale)
        setStatus(strings.imported)
      } catch {
        setStatus(strings.importError)
      }
    }
    reader.readAsText(file)
  }

  const handleReset = () => {
    if (!confirm(strings.resetConfirm)) return
    setStore(EMPTY_STORE)
  }

  const handleCopyForAi = async () => {
    const to: CvToolLocale = locale === "en" ? "hu" : "en"
    aiPlanRef.current = { from: locale, to }
    const prompt = buildTranslationPrompt(extractTranslatable(cv), to === "hu" ? "Hungarian" : "English")
    try {
      await navigator.clipboard.writeText(prompt)
      setStatus(strings.copiedForAi)
    } catch {
      setStatus(strings.copyForAiError)
    }
  }

  const handlePasteAiTranslation = () => {
    const pasted = window.prompt(strings.pasteAiPrompt)
    if (!pasted) return
    try {
      const parsed: unknown = JSON.parse(pasted)
      if (looksLikeFullCvData(parsed)) {
        setStatus(strings.pasteAiWrongShape)
        return
      }
      // Anything that is not shaped like a translation (e.g. {} or an
      // unrelated object) must not overwrite the other language's CV.
      if (!looksLikeTranslatablePayload(parsed)) {
        setStatus(strings.pasteAiError)
        return
      }
      const plan = aiPlanRef.current ?? { from: locale, to: locale === "en" ? "hu" : "en" }
      const hasContent = JSON.stringify(store[plan.to]) !== JSON.stringify(EMPTY_STORE[plan.to])
      if (hasContent && !confirm(strings.overwriteConfirm)) return
      const translated = applyTranslatable(store[plan.from], parsed as TranslatablePayload)
      setStore((s) => ({ ...s, [plan.to]: { ...translated, photoDataUrl: null } }))
      setLocale(plan.to)
      setStatus(strings.pasteAiSuccess)
    } catch {
      setStatus(strings.pasteAiError)
    }
  }

  const handlePasteJsonImport = () => {
    const pasted = window.prompt(strings.pasteJsonPrompt)
    if (!pasted) return
    try {
      const parsed: unknown = JSON.parse(pasted)
      if (looksLikeTranslatablePayload(parsed)) {
        setStatus(strings.pasteJsonWrongShape)
        return
      }
      const result = importCv(store, parsed, locale)
      setStore(result.store)
      setLocale(result.locale)
      setStatus(strings.pasteJsonSuccess)
    } catch {
      setStatus(strings.pasteJsonError)
    }
  }

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setStatus(strings.linkCopied)
    } catch {
      setStatus(strings.copyLinkError)
    }
  }

  if (!loaded) return null

  return (
    <div className="cv-tool-page" data-mobile-view={mobileView}>
      <div className="cv-tool-mobile-tabs">
        <button
          className={mobileView === "editor" ? "active" : ""}
          onClick={() => setMobileView("editor")}
        >
          {strings.editTab}
        </button>
        <button
          className={mobileView === "preview" ? "active" : ""}
          onClick={() => setMobileView("preview")}
        >
          {strings.previewTab}
        </button>
      </div>
      <div className="cv-tool-editor">
        {inApp && (
          <div className="cv-tool-inapp" role="note">
            <p>{strings.inAppNotice}</p>
            <button onClick={handleCopyLink}>{strings.copyLink}</button>
          </div>
        )}
        <div className="cv-tool-toolbar">
          <Link href={locale === "hu" ? "/hu/projects" : "/projects"}>{strings.backToProjects}</Link>
          <button onClick={() => window.print()}>{strings.exportPdf}</button>
          <button onClick={handleExport}>{strings.exportJson}</button>
          <button onClick={handleImportClick}>{strings.importJson}</button>
          <button onClick={handlePasteJsonImport}>{strings.pasteJson}</button>
          <button onClick={handleReset}>{strings.reset}</button>
          <button onClick={handleCopyForAi}>{strings.copyForAi}</button>
          <button onClick={handlePasteAiTranslation}>{strings.pasteAiTranslation}</button>
          <span className="cv-tool-lang" role="group" aria-label={strings.languageGroup}>
            <button className={locale === "en" ? "active" : ""} aria-pressed={locale === "en"} onClick={() => setLocale("en")}>
              EN
            </button>
            <button className={locale === "hu" ? "active" : ""} aria-pressed={locale === "hu"} onClick={() => setLocale("hu")}>
              HU
            </button>
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) handleImportFile(file)
              e.target.value = ""
            }}
          />
          <span className="cv-tool-status">{status}</span>
        </div>
        {overflowPx > 0 ? (
          <div className="cv-tool-overflow-warning">{strings.overflowWarning.replace("{px}", String(overflowPx))}</div>
        ) : null}
        <div className="cv-tool-form">
          <CvEditorForm cv={cv} sample={sample} locale={locale} onChange={setCv} />
        </div>
      </div>
      <div className="cv-tool-preview-pane" ref={previewRef}>
        <div className="cv-page-scale-wrap" style={{ "--cv-scale": previewScale } as React.CSSProperties}>
          <CvTemplate cv={cv} sample={sample} locale={locale} />
        </div>
      </div>
    </div>
  )
}
