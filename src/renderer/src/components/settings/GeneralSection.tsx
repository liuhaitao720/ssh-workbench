import { useEffect, useId, useRef } from 'react'
import type { ReactElement } from 'react'
import { useAppStore } from '../../store'
import type { Theme } from '../../theme'
import { changeFontFamily, changeFontSize } from '../TerminalPanel'
import { FONT_FAMILY_WHITELIST } from '../../font-family'
import { FONT_SIZE_MAX, FONT_SIZE_MIN, clampFontSize, loadFontSize } from '../../font-size'
import { LANGUAGE_LABELS, useI18n, useLanguageStore } from '../../i18n'
import type { Language } from '../../i18n'
import { Icon } from '../icons'

export interface GeneralSectionProps {
  fontFamily: string
  setFontFamily: (val: string) => void
  fontSizeInput: string
  setFontSizeInput: (val: string) => void
  installedFonts: string[]
  closeToTray: boolean
  setCloseToTray: (val: boolean) => void
  launchAtLogin: boolean
  setLaunchAtLogin: (val: boolean) => void
  downloadDir: string
  setDownloadDir: (val: string) => void
  downloadMode: 'direct' | 'ask'
  setDownloadMode: (val: 'direct' | 'ask') => void
  downloadPerConn: boolean
  setDownloadPerConn: (val: boolean) => void
}

export function GeneralSection({
  fontFamily,
  setFontFamily,
  fontSizeInput,
  setFontSizeInput,
  installedFonts,
  closeToTray,
  setCloseToTray,
  launchAtLogin,
  setLaunchAtLogin,
  downloadDir,
  setDownloadDir,
  downloadMode,
  setDownloadMode,
  downloadPerConn,
  setDownloadPerConn
}: GeneralSectionProps): ReactElement {
  const t = useI18n()
  const language = useLanguageStore((s) => s.language)
  const setLanguage = useLanguageStore((s) => s.setLanguage)
  const theme = useAppStore((s) => s.theme)
  const setTheme = useAppStore((s) => s.setTheme)
  const termFollowsTheme = useAppStore((s) => s.termFollowsTheme)
  const setTermFollowsTheme = useAppStore((s) => s.setTermFollowsTheme)
  const idPrefix = useId()

  const dlSaveTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (dlSaveTimerRef.current !== null) window.clearTimeout(dlSaveTimerRef.current)
    }
  }, [])

  const scheduleSaveDownloadDir = (val: string): void => {
    if (dlSaveTimerRef.current !== null) window.clearTimeout(dlSaveTimerRef.current)
    dlSaveTimerRef.current = window.setTimeout(() => {
      dlSaveTimerRef.current = null
      void window.cwb.setAppSettings({ downloadDir: val })
    }, 300)
  }

  const flushDownloadDir = (val: string): void => {
    if (dlSaveTimerRef.current !== null) {
      window.clearTimeout(dlSaveTimerRef.current)
      dlSaveTimerRef.current = null
    }
    void window.cwb.setAppSettings({ downloadDir: val })
  }

  const themeChoices: ReadonlyArray<{ value: Theme; label: string }> = [
    { value: 'system', label: t('settings.themeSystem') },
    { value: 'dark', label: t('settings.themeDark') },
    { value: 'light', label: t('settings.themeLight') }
  ]

  const applyFontSize = (raw: string): void => {
    setFontSizeInput(raw)
    if (raw.trim() === '') return
    const num = Number(raw)
    if (Number.isNaN(num)) return
    const applied = changeFontSize(clampFontSize(num) - loadFontSize())
    setFontSizeInput(String(applied))
  }

  const stepFontSize = (delta: number): void => {
    const applied = changeFontSize(delta)
    setFontSizeInput(String(applied))
  }

  const fontOptions =
    installedFonts.length > 0 ? installedFonts : (FONT_FAMILY_WHITELIST as readonly string[])
  const currentFontSize = loadFontSize()

  return (
    <div className="dialog-section settings-grid">
      {/* 外观 */}
      <section className="settings-card">
        <h3 className="settings-card-title">{t('settings.sectionAppearance')}</h3>
        <p className="settings-card-desc">{t('settings.generalAppearanceDesc')}</p>
        <div className="settings-form">
          <div className="form-row">
            <span className="form-label">{t('settings.themeAria')}</span>
            <div className="form-control theme-choice" role="radiogroup" aria-label={t('settings.themeAria')}>
              {themeChoices.map((c) => (
                <label key={c.value}>
                  <input
                    type="radio"
                    name="ui-theme"
                    checked={theme === c.value}
                    onChange={() => setTheme(c.value)}
                  />
                  {c.label}
                </label>
              ))}
            </div>
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor={`${idPrefix}-lang`}>
              {t('settings.language')}
            </label>
            <div className="form-control">
              <select
                id={`${idPrefix}-lang`}
                className="settings-select val"
                aria-label={t('settings.language')}
                value={language}
                onChange={(e) => setLanguage(e.target.value as Language)}
              >
                {(Object.keys(LANGUAGE_LABELS) as Language[]).map((lang) => (
                  <option key={lang} value={lang}>
                    {LANGUAGE_LABELS[lang]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="form-row form-row-check">
            <label className="settings-check" htmlFor={`${idPrefix}-term-follow`}>
              <input
                id={`${idPrefix}-term-follow`}
                type="checkbox"
                checked={termFollowsTheme}
                onChange={(e) => setTermFollowsTheme(e.target.checked)}
              />
              <span>{t('settings.termFollow')}</span>
            </label>
            <p className="settings-field-hint">{t('settings.termFollowHint')}</p>
          </div>
        </div>
      </section>

      {/* 终端 */}
      <section className="settings-card">
        <h3 className="settings-card-title">{t('settings.sectionTerminal')}</h3>
        <p className="settings-card-desc">{t('settings.generalTerminalDesc')}</p>
        <div className="settings-form">
          <div className="form-row">
            <label className="form-label" htmlFor={`${idPrefix}-font`}>
              {t('settings.fontAria')}
            </label>
            <div className="form-control">
              <select
                id={`${idPrefix}-font`}
                className="settings-select val"
                aria-label={t('settings.fontAria')}
                value={fontFamily}
                onChange={(e) => {
                  const applied = changeFontFamily(e.target.value)
                  setFontFamily(applied)
                }}
              >
                {fontOptions.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor={`${idPrefix}-font-size`}>
              {t('settings.fontSizeAria')}
            </label>
            <div className="form-control">
              <div className="num-stepper">
                <button
                  type="button"
                  className="btn small stepper-btn"
                  aria-label={t('settings.fontSizeDecrease')}
                  disabled={currentFontSize <= FONT_SIZE_MIN}
                  onClick={() => stepFontSize(-1)}
                >
                  <Icon name="minus" size={12} />
                </button>
                <input
                  id={`${idPrefix}-font-size`}
                  className="settings-num"
                  type="number"
                  aria-label={t('settings.fontSizeAria')}
                  min={FONT_SIZE_MIN}
                  max={FONT_SIZE_MAX}
                  step={1}
                  value={fontSizeInput}
                  onChange={(e) => applyFontSize(e.target.value)}
                  onBlur={() => setFontSizeInput(String(loadFontSize()))}
                />
                <button
                  type="button"
                  className="btn small stepper-btn"
                  aria-label={t('settings.fontSizeIncrease')}
                  disabled={currentFontSize >= FONT_SIZE_MAX}
                  onClick={() => stepFontSize(1)}
                >
                  <Icon name="plus" size={12} />
                </button>
              </div>
              <span className="hint-inline">
                {t('settings.fontSizeHint', { min: FONT_SIZE_MIN, max: FONT_SIZE_MAX })}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 启动与窗口 */}
      <section className="settings-card">
        <h3 className="settings-card-title">{t('settings.startupTitle')}</h3>
        <p className="settings-card-desc">{t('settings.generalStartupDesc')}</p>
        <div className="settings-form">
          <div className="form-row">
            <span className="form-label">{t('settings.closeBehaviorLabel')}</span>
            <div className="form-control theme-choice" role="radiogroup" aria-label={t('settings.closeBehaviorAria')}>
              <label>
                <input
                  type="radio"
                  name="close-behavior"
                  checked={closeToTray}
                  onChange={() => {
                    setCloseToTray(true)
                    void window.cwb.setAppSettings({ closeToTray: true })
                  }}
                />
                {t('settings.closeToTray')}
              </label>
              <label>
                <input
                  type="radio"
                  name="close-behavior"
                  checked={!closeToTray}
                  onChange={() => {
                    setCloseToTray(false)
                    void window.cwb.setAppSettings({ closeToTray: false })
                  }}
                />
                {t('settings.quitApp')}
              </label>
            </div>
          </div>
          <div className="form-row form-row-check">
            <label className="settings-check" htmlFor={`${idPrefix}-autostart`}>
              <input
                id={`${idPrefix}-autostart`}
                type="checkbox"
                checked={launchAtLogin}
                onChange={(e) => {
                  setLaunchAtLogin(e.target.checked)
                  void window.cwb.setAppSettings({ launchAtLogin: e.target.checked })
                }}
              />
              <span>{t('settings.launchAtLogin')}</span>
            </label>
            <p className="settings-field-hint">{t('settings.startupHint')}</p>
          </div>
        </div>
      </section>

      {/* 文件传输（仅本机作用域） */}
      <section className="settings-card">
        <h3 className="settings-card-title">{t('settings.sectionTransfers')}</h3>
        <p className="settings-card-desc">{t('settings.generalTransfersDesc')}</p>
        <div className="settings-form">
          <div className="form-row">
            <label className="form-label" htmlFor={`${idPrefix}-dl-dir`}>
              {t('settings.downloadDir')}
            </label>
            <div className="form-control">
              <input
                id={`${idPrefix}-dl-dir`}
                className="settings-input grow mono"
                type="text"
                aria-label={t('settings.downloadDir')}
                placeholder={t('settings.downloadDirHint')}
                value={downloadDir}
                onChange={(e) => {
                  setDownloadDir(e.target.value)
                  scheduleSaveDownloadDir(e.target.value)
                }}
                onBlur={(e) => flushDownloadDir(e.target.value)}
              />
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  void window.cwb.pickDirectory().then((d) => {
                    if (d !== null) {
                      setDownloadDir(d)
                      flushDownloadDir(d)
                    }
                  })
                }
              >
                {t('settings.browseDir')}
              </button>
            </div>
          </div>
          <div className="form-row">
            <span className="form-label">{t('settings.downloadMode')}</span>
            <div className="form-control theme-choice" role="radiogroup" aria-label={t('settings.downloadMode')}>
              <label>
                <input
                  type="radio"
                  name="dl-mode"
                  checked={downloadMode === 'direct'}
                  onChange={() => {
                    setDownloadMode('direct')
                    void window.cwb.setAppSettings({ downloadMode: 'direct' })
                  }}
                />
                {t('settings.downloadDirect')}
              </label>
              <label>
                <input
                  type="radio"
                  name="dl-mode"
                  checked={downloadMode === 'ask'}
                  onChange={() => {
                    setDownloadMode('ask')
                    void window.cwb.setAppSettings({ downloadMode: 'ask' })
                  }}
                />
                {t('settings.downloadAsk')}
              </label>
            </div>
          </div>
          <div className="form-row form-row-check">
            <label className="settings-check" htmlFor={`${idPrefix}-dl-per-conn`}>
              <input
                id={`${idPrefix}-dl-per-conn`}
                type="checkbox"
                checked={downloadPerConn}
                onChange={(e) => {
                  setDownloadPerConn(e.target.checked)
                  void window.cwb.setAppSettings({ downloadPerConnection: e.target.checked })
                }}
              />
              <span>{t('settings.downloadPerConn')}</span>
            </label>
            <p className="settings-field-hint">{t('settings.downloadPerConnHint')}</p>
          </div>
        </div>
      </section>
    </div>
  )
}
