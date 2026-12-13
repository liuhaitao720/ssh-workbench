import type { PortForwardRule } from '../../../shared/types'
import { useI18n } from '../i18n'

/**
 * v2.7.0 端口转发规则编辑器（§9.1，档案级规则表单段）。
 * - 受控组件：forwards/onChange 由宿主表单持有（SshConnectionDialog 与
 *   ConnectionsSettings 两个入口共用；规则随 ConnectionRecord.forwards 持久化）
 * - remoteHost 不提供输入——决议④回环白名单在 main 侧三处防线代码强制，
 *   UI 固定展示 127.0.0.1（传入的非法 host 也会被归一/拒绝，此处仅展示）
 * - 轻校验贴行展示（端口范围/本地端口重复）；save 时 main 侧 parseForwards
 *   同口收紧兜底（renderer 校验只是体验层，不作为安全边界）
 * - 删到空 = 不落 forwards 键（宿主按 length>0 条件展开），等效清除既有规则
 */

let ruleSeq = 0
/** 新行 id：profile 内唯一即可（main 侧缺 id 亦会补 uuid；此处自带减少换档漂移） */
const newRuleId = (): string => `fw-${Date.now().toString(36)}-${(ruleSeq += 1)}`

const EMPTY_ROW: PortForwardRule = {
  id: '',
  localPort: 0,
  remoteHost: '127.0.0.1',
  remotePort: 0,
  enabled: true
}

export function ForwardsEditor({
  forwards,
  onChange,
  disabled = false
}: {
  forwards: PortForwardRule[]
  onChange: (next: PortForwardRule[]) => void
  disabled?: boolean
}) {
  const t = useI18n()

  const patchRow = (id: string, patch: Partial<PortForwardRule>): void => {
    onChange(forwards.map((f) => (f.id === id ? { ...f, ...patch } : f)))
  }

  const addRow = (): void => {
    onChange([...forwards, { ...EMPTY_ROW, id: newRuleId() }])
  }

  const removeRow = (id: string): void => {
    onChange(forwards.filter((f) => f.id !== id))
  }

  return (
    <div className="form-row forwards-editor" data-testid="forwards-editor">
      <span className="form-label">{t('conn.forward.section')}</span>
      <div className="form-control">
        <p className="hint-small">{t('conn.forward.hint')}</p>
        {forwards.length > 0 && (
          <div role="list" aria-label={t('conn.forward.rulesAria')} className="forwards-rows">
            <div className="forward-row forward-head" aria-hidden="true">
              <span>{t('conn.forward.namePh')}</span>
              <span>{t('conn.forward.localPort')}</span>
              <span />
              <span />
              <span>{t('conn.forward.remotePort')}</span>
              <span />
              <span />
            </div>
            {forwards.map((f) => {
              const localBad =
                !Number.isInteger(f.localPort) || f.localPort < 1 || f.localPort > 65535
              const remoteBad =
                !Number.isInteger(f.remotePort) || f.remotePort < 1 || f.remotePort > 65535
              const dupe = forwards.filter((x) => x.localPort === f.localPort).length > 1
              return (
                <div
                  role="listitem"
                  key={f.id}
                  className="forward-row"
                  data-enabled={f.enabled ? 'true' : 'false'}
                >
                  <input
                    className="settings-input forward-name"
                    type="text"
                    placeholder={t('conn.forward.namePh')}
                    aria-label={t('conn.forward.namePh')}
                    maxLength={40}
                    value={f.name ?? ''}
                    disabled={disabled}
                    onChange={(e) => patchRow(f.id, { name: e.target.value })}
                  />
                  <input
                    className="settings-num forward-port"
                    type="number"
                    min={1}
                    max={65535}
                    aria-label={t('conn.forward.localPort')}
                    aria-invalid={localBad || dupe || undefined}
                    value={f.localPort === 0 ? '' : String(f.localPort)}
                    disabled={disabled}
                    onChange={(e) => {
                      const n = Number(e.target.value)
                      patchRow(f.id, { localPort: e.target.value === '' ? 0 : n })
                    }}
                  />
                  <span className="forward-arrow mono" aria-hidden="true">
                    →
                  </span>
                  <span className="forward-host mono">{t('conn.forward.remoteHostFixed')}</span>
                  <input
                    className="settings-num forward-port"
                    type="number"
                    min={1}
                    max={65535}
                    aria-label={t('conn.forward.remotePort')}
                    aria-invalid={remoteBad || undefined}
                    value={f.remotePort === 0 ? '' : String(f.remotePort)}
                    disabled={disabled}
                    onChange={(e) => {
                      const n = Number(e.target.value)
                      patchRow(f.id, { remotePort: e.target.value === '' ? 0 : n })
                    }}
                  />
                  <label className="forward-enabled">
                    <input
                      type="checkbox"
                      checked={f.enabled}
                      aria-label={t('conn.forward.enabled')}
                      disabled={disabled}
                      onChange={(e) => patchRow(f.id, { enabled: e.target.checked })}
                    />
                    {t('conn.forward.enabledShort')}
                  </label>
                  <button
                    type="button"
                    className="btn small forward-remove"
                    aria-label={t('conn.forward.remove')}
                    title={t('conn.forward.remove')}
                    disabled={disabled}
                    onClick={() => removeRow(f.id)}
                  >
                    ✕
                  </button>
                  {(localBad || remoteBad || dupe) && (
                    <p className="ssh-field-error forward-error" role="alert">
                      {dupe ? t('conn.forward.dupePort') : t('conn.forward.badPort')}
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        )}
        <button type="button" className="btn small" disabled={disabled} onClick={addRow}>
          ＋ {t('conn.forward.add')}
        </button>
      </div>
    </div>
  )
}
