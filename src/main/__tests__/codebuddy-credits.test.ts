import { describe, expect, it, vi } from 'vitest'
import {
  fetchCodeBuddyCredits,
  mergeCodeBuddyCredits,
  parseExpiryMs,
  readCodeBuddyCredentials,
  resetCodeBuddyCreditsCache
} from '../codebuddy-credits'

/**
 * CodeBuddy 积分只读查询（cc-switch 同款）：解析官方 summary + legacy 响应为脱敏摘要。
 * 凭据红线：任何返回值都不得含 token / 原始响应。
 */

const NOW = Date.parse('2026-12-09T00:00:00Z')

const summary = {
  code: 0,
  data: {
    Packages: [
      { CycleRemainCapacity: '369.71000001', CycleCapacitySize: '500', CapacityUnit: 'credits' },
      { CycleRemainCapacityPrecise: '0', CycleCapacitySizePrecise: '100' }
    ]
  }
}

const legacy = {
  code: 0,
  data: {
    Response: {
      Data: {
        Accounts: [
          {
            PackageName: '签到包',
            CycleCapacityRemainPrecise: '69.71000001',
            CycleCapacitySizePrecise: '100',
            DeductionEndTime: 1799047375000,
            CycleEndTime: '2027-01-04 15:22:55'
          },
          {
            PackageName: '过期包',
            CapacityRemain: 0,
            ExpiredTime: '2026-12-03 15:27:48'
          }
        ]
      }
    }
  }
}

describe('parseExpiryMs（多形态时间 → epoch ms）', () => {
  it('epoch 秒 / 毫秒 / RFC3339 / 本地时间字符串', () => {
    expect(parseExpiryMs(1799047375)).toBe(1799047375000)
    expect(parseExpiryMs(1799047375000)).toBe(1799047375000)
    expect(parseExpiryMs('2026-12-09T00:00:00Z')).toBe(NOW)
    expect(parseExpiryMs('2027-01-04 15:22:55')).toBe(new Date(2027, 0, 4, 15, 22, 55).getTime())
    expect(parseExpiryMs('')).toBeNull()
    expect(parseExpiryMs(undefined)).toBeNull()
  })
})

describe('mergeCodeBuddyCredits（official 响应 → 脱敏积分摘要）', () => {
  it('summary 给余额、legacy 给逐包到期；取最近到期，忽略已用完包', () => {
    const v = mergeCodeBuddyCredits(summary, legacy, NOW, NOW)
    expect(v.status).toBe('ok')
    expect(v.remaining).toBeCloseTo(369.71, 2)
    expect(v.total).toBe(600)
    expect(v.expireAt).toBe(1799047375000)
    expect(v.packages).toHaveLength(1)
    expect(v.packages[0]?.name).toBe('签到包')
    expect(JSON.stringify(v)).not.toContain('token')
  })

  it('DeductionEndTime 为 2049 占位时回退 CycleEndTime', () => {
    const withPlaceholder = {
      data: {
        Accounts: [
          {
            CycleCapacityRemain: 50,
            DeductionEndTime: Date.parse('2049-01-01T00:00:00Z'),
            CycleEndTime: '2027-01-04 15:22:55'
          }
        ]
      }
    }
    const v = mergeCodeBuddyCredits({}, withPlaceholder, NOW, NOW)
    expect(v.status).toBe('ok')
    expect(v.expireAt).toBe(new Date(2027, 0, 4, 15, 22, 55).getTime())
  })

  it('长期有效包不显示远未来到期', () => {
    const v = mergeCodeBuddyCredits(
      {},
      { data: { Accounts: [{ CycleCapacityRemain: 5, DeductionEndTime: 4102444800000 }] } },
      NOW,
      NOW
    )
    expect(v.status).toBe('ok')
    expect(v.expireAt).toBeUndefined()
  })

  it('两路都无积分数据时 unavailable，不误报 0 积分', () => {
    expect(mergeCodeBuddyCredits({}, {}, NOW, NOW).status).toBe('unavailable')
    expect(mergeCodeBuddyCredits({ code: 10085 }, { code: 403 }, NOW, NOW).status).toBe('unavailable')
  })

  it('summary 缺失时用 legacy 逐包余额兜底', () => {
    const v = mergeCodeBuddyCredits({}, legacy, NOW, NOW)
    expect(v.status).toBe('ok')
    expect(v.remaining).toBeCloseTo(69.71, 2)
    expect(v.total).toBeNull()
  })
})

describe('fetchCodeBuddyCredits（远程 VM 链路）', () => {
  it('经 execRemote 取回官方响应 → 合并为脱敏摘要，凭据不进命令行', async () => {
    resetCodeBuddyCreditsCache()
    const execRemote = vi.fn(async (_cid: string, _cmd: string) => ({
      stdout: `\n${JSON.stringify({ summary, legacy })}`,
      code: 0
    }))
    const v = await fetchCodeBuddyCredits({ connectionId: 'cid-1', execRemote, forceRefresh: true })
    expect(execRemote).toHaveBeenCalledOnce()
    // 凭据红线：命令里只有静态脚本，不含任何真实 token
    expect(execRemote.mock.calls[0]?.[1]).not.toMatch(/eyJ[\w-]{20}/)
    // SSH 非交互 shell 里 node 常不在 PATH（nvm），必须探测 nvm 目录
    expect(execRemote.mock.calls[0]?.[1]).toContain('/.nvm/versions/node/')
    expect(v.status).toBe('ok')
    expect(v.remaining).toBeCloseTo(369.71, 2)
  })

  it('远端无 node → 明确 unavailable 错误，不静默变成「积分 —」', async () => {
    resetCodeBuddyCreditsCache()
    const execRemote = vi.fn(async (_cid: string, _cmd: string) => ({
      stdout: '{"error":"node-not-found"}',
      code: 0
    }))
    const v = await fetchCodeBuddyCredits({ connectionId: 'cid-2', execRemote, forceRefresh: true })
    expect(v.status).toBe('unavailable')
    expect(v.error).toBe('node-not-found')
  })

  it('远端未登录 → need-login 而非 unavailable', async () => {
    resetCodeBuddyCreditsCache()
    const execRemote = vi.fn(async (_cid: string, _cmd: string) => ({
      stdout: '{"needLogin":true}',
      code: 0
    }))
    const v = await fetchCodeBuddyCredits({ connectionId: 'cid-3', execRemote, forceRefresh: true })
    expect(v.status).toBe('need-login')
  })
})

describe('readCodeBuddyCredentials（本地登录态）', () => {
  it('缺文件返回 null，不抛错', () => {
    expect(readCodeBuddyCredentials(['/nonexistent/path/auth.info'])).toBeNull()
  })
})
