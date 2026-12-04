import { useRef } from 'react'
import type { KeyboardEvent } from 'react'
import { useAppStore } from '../store'
import { useI18n } from '../i18n'

/**
 * v1.7.0 设置中心作用域条（顶部切换——本机 | 各连接）：
 * - tab 集 = 开发连接档案列表（动态增删——删除连接即删除作用域）
 * - 状态点 = 连接四态胶囊同源（绿=已连接；灰=其余）
 * - v2.4.1：移除「＋新建」伪作用域；连接档案只在本机作用域维护，新建从「连接与自检」页进入
 * - 右侧常显当前作用域数据源提示（本机 userData / VM ~/.cwb）
 */
export const NEW_SCOPE = '__new__'

export function SettingsScopeBar() {
  const t = useI18n()
  const connections = useAppStore((s) => s.connections)
  const connectionStates = useAppStore((s) => s.connectionStates)
  const scope = useAppStore((s) => s.settingsScope)
  const setSettingsScope = useAppStore((s) => s.setSettingsScope)
  const tablistRef = useRef<HTMLDivElement>(null)

  const devConnections = connections.filter((c) => c.kind !== 'ssh')
  const tabIds = ['local', ...devConnections.map((c) => c.id)]

  const isActive = (v: 'local' | string): boolean => scope === v
  const source =
    scope === 'local'
      ? t('settings.scopeSourceLocal')
      : scope === NEW_SCOPE
        ? t('settings.scopeSourceNew')
        : t('settings.scopeSourceRemote', {
            name: connections.find((c) => c.id === scope)?.name ?? ''
          })

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return
    const curIndex = tabIds.indexOf(scope)
    if (curIndex < 0 && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    let nextIndex = curIndex
    if (e.key === 'Home') nextIndex = 0
    else if (e.key === 'End') nextIndex = tabIds.length - 1
    else if (e.key === 'ArrowRight') nextIndex = (curIndex + 1) % tabIds.length
    else nextIndex = (curIndex - 1 + tabIds.length) % tabIds.length
    const nextId = tabIds[nextIndex]
    setSettingsScope(nextId)
    const buttons = tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    buttons?.[nextIndex]?.focus()
  }

  return (
    <div className="scope-bar" data-testid="settings-scope-bar">
      <div
        ref={tablistRef}
        className="scope-tabs"
        role="tablist"
        aria-label={t('settings.scopeBarLabel')}
        onKeyDown={onTabKeyDown}
      >
        <button
          type="button"
          role="tab"
          aria-selected={isActive('local')}
          className={`scope-tab${isActive('local') ? ' active' : ''}`}
          onClick={() => setSettingsScope('local')}
        >
          {t('settings.scopeLocal')}
        </button>
        {/* v2.1.2 ②：设置作用域条无纯 SSH tab——纯 SSH 增删改在 SSH 视图完成 */}
        {devConnections.map((c) => {
          const st = connectionStates[c.id]?.state
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={isActive(c.id)}
              className={`scope-tab${isActive(c.id) ? ' active' : ''}`}
              onClick={() => setSettingsScope(c.id)}
              data-testid={`scope-tab-${c.id}`}
            >
              <span className="scope-dot" data-state={st ?? 'offline'} />
              {c.name}
              <span className="scope-sub">{c.host}</span>
            </button>
          )
        })}
      </div>
      <span className="scope-src">{source}</span>
    </div>
  )
}
