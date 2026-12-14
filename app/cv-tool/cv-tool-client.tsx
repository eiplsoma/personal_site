"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import Link from "next/link"
import { CvEditorForm } from "./_components/cv-editor-form"
import { CvTemplate } from "./_components/cv-template"
import { EMPTY_CV, sampleCvFor } from "./_components/default-cv"
import { sanitizeCv } from "./_components/sanitize-cv"
import {
  extractTranslatable,
  applyTranslatable,
  buildTranslationPrompt,
  looksLikeFullCvData,
  looksLikeTranslatablePayload,
  type TranslatablePayload,
} from "./_components/translate-payload"
import { STORAGE_KEY, type CvData } from "./_components/cv-tool-types"
import { CV_TOOL_LOCALE_KEY, cvToolStrings, localeFromImport, type CvToolLocale } from "./_components/cv-tool-i18n"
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
  const [cv, setCv] = useState<CvData>(EMPTY_CV)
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

  useEffect(() => {
    let initialLocale: CvToolLocale = "en"
    try {
      const savedLocale = localStorage.getItem(CV_TOOL_LOCALE_KEY)
      if (savedLocale === "en" || savedLocale === "hu") initialLocale = savedLocale
      // localStorage is only readable client-side, so hydrating from it has
      // to happen in an effect - there's no render-time alternative here.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLocale(initialLocale)

      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        setCv(sanitizeCv(JSON.parse(raw), EMPTY_CV))
      }
    } catch {
      // corrupt or inaccessible storage - fall back to the empty default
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
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cv))
      // Status reflects the outcome of the write above (success/timestamp or
      // the catch below) - it can't be computed at render time.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStatus(`${cvToolStrings[locale].toolbar.savedPrefix}${new Date().toLocaleTimeString()}`)
    } catch {
      setStatus(cvToolStrings[locale].toolbar.saveError)
    }
  }, [cv, loaded, locale])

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
    const blob = new Blob([JSON.stringify({ ...cv, locale }, null, 2)], { type: "application/json" })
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
        const parsed = JSON.parse(reader.result as string)
        setCv(sanitizeCv(parsed, EMPTY_CV))
        const importedLocale = localeFromImport(parsed)
        if (importedLocale) setLocale(importedLocale)
        setStatus(strings.imported)
      } catch {
        setStatus(strings.importError)
      }
    }
    reader.readAsText(file)
  }

  const handleReset = () => {
    if (!confirm(strings.resetConfirm)) return
    setCv(EMPTY_CV)
  }

  const handleCopyForAi = async () => {
    const targetLanguage = locale === "en" ? "Hungarian" : "English"
    const prompt = buildTranslationPrompt(extractTranslatable(cv), targetLanguage)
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
      setCv(applyTranslatable(cv, parsed as TranslatablePayload))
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
      setCv(sanitizeCv(parsed, EMPTY_CV))
      const importedLocale = localeFromImport(parsed)
      if (importedLocale) setLocale(importedLocale)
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
          <button onClick={() => setLocale(locale === "en" ? "hu" : "en")}>{locale === "en" ? "HU" : "EN"}</button>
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
