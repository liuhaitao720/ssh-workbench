/**
 * 宿主无关的 Push / Pull / Merge 弹窗桥接契约与默认中文文案。
 * 宿主可通过 `createSyncBridgeFromInvoke` 直接复用 `git_workbench_invoke` 单通道，
 * 也可传入自定义实现（如 claude-workbench 复用 `window.cwb.*` 与 `useI18n`）。
 */
import type {
  GitWorkbenchInvokeResult,
  GitWorkbenchOp,
  WorkbenchCommitDetail,
  WorkbenchDiffFile,
  WorkbenchMergeOptions,
  WorkbenchPullOptions,
  WorkbenchPushOptions,
  WorkbenchPushPreview,
  WorkbenchRepoStatus
} from '../../../shared/git-workbench'

export type SyncTranslateFn = (key: string, vars?: Record<string, string>) => string

export interface GitSyncBridge {
  getRepoStatus(
    repoDir?: string
  ): Promise<{ ok: true; status: WorkbenchRepoStatus } | { ok: false; error: string }>
  getPushPreview(
    opts: { localBranch: string; remote: string; remoteBranch: string; limit?: number },
    repoDir?: string
  ): Promise<{ ok: true; preview: WorkbenchPushPreview } | { ok: false; error: string }>
  getCommitDetail(
    hash: string,
    repoDir?: string
  ): Promise<{ ok: true; detail: WorkbenchCommitDetail } | { ok: false; error: string }>
  getCommitFileDiff(
    hash: string,
    path: string,
    repoDir?: string
  ): Promise<{ ok: true; detail: WorkbenchDiffFile } | { ok: false; error: string }>
  fetch(prune: boolean, repoDir?: string): Promise<{ ok: boolean; error?: string }>
  push(opts: WorkbenchPushOptions, repoDir?: string): Promise<{ ok: boolean; error?: string }>
  pull(opts: WorkbenchPullOptions, repoDir?: string): Promise<{ ok: boolean; error?: string }>
  merge(opts: WorkbenchMergeOptions, repoDir?: string): Promise<{ ok: boolean; error?: string }>
  copyText(text: string): Promise<void>
  t?: SyncTranslateFn
}

const DEFAULT_MESSAGES: Record<string, string> = {
  'common.cancel': '取消',
  'common.close': '关闭',
  'common.loading': '加载中…',
  'review.binary': '二进制文件，无法展示行级差异',
  'git.busy': '处理中…',
  'git.actionFailed': '操作失败',
  'git.repoSelect': '选择 Git 仓库',
  'git.detailHint': '点击左侧提交查看详情与变更文件',
  'git.noMessage': '（无提交信息）',
  'git.noFiles': '无变更文件',
  'git.noDiff': '无差异内容',
  'git.pushTitle': '推送（git push）',
  'git.pushConfirm': '推送',
  'git.pushForceWarn': '⚠ 强推会覆盖远端历史且不可恢复，请确认你拥有该分支。',
  'git.pushMirrorTag': '镜像仓',
  'git.pushMirrorHint': '当前处于本地镜像仓；此处推送至配置的 Git 远程仓库。',
  'git.pushFetchRefresh': 'Fetch & 刷新',
  'git.pushLocalBranch': '本地分支',
  'git.pushRemote': '远程仓库',
  'git.pushRemoteBranch': '目标分支',
  'git.pushRemoteBranchHint': '直接修改分支名即可在远端创建新分支',
  'git.pushRemoteBranchPh': '新分支名或已有分支',
  'git.pushAllRepos': '全部仓库 ({n})',
  'git.pushDefineRemote': '配置远程…',
  'git.pushBehindWarn': '⚠ 远端分支有新提交，建议先拉取后再推送。',
  'git.pushDetachedWarn': '当前处于 detached HEAD 状态，请先选择要推送的本地分支。',
  'git.pushUpToLabel': '仅推至 {short}',
  'git.pushUpToHere': '仅推送到此提交（右键同样生效）',
  'git.pushNewBranchEmpty': '无独有新提交；推送将在远端创建此分支。',
  'git.pushNoCommits': '没有需要推送的新提交。',
  'git.pushTruncated': '仅展示最新 {shown} 条，共 {total} 条待推送。',
  'git.pushFailedTitle': '推送失败',
  'git.pushCopyErr': '复制错误',
  'git.pushCopied': '已复制',
  'git.pushRejectedHint': '远端存在未合并提交，可先拉取后重试：',
  'git.pushRecoverMerge': 'Pull (Merge)',
  'git.pushRecoverRebase': 'Pull (Rebase)',
  'git.pushForceLease': '安全强推 (--force-with-lease)',
  'git.pushForceLeaseWarn': '⚠ 将使用 --force-with-lease 推送（仅当远端未出现新提交时覆盖）。',
  'git.pushForceBtn': '强制推送 (-f)',
  'git.pushProtectedWarn': '目标分支 {branch} 属于受保护分支，请输入分支名以确认！',
  'git.pushProtectedPh': '输入 {branch} 确认',
  'git.pushSetUpstream': '建立上游跟踪 (-u)',
  'git.pushTagsLabel': '标签',
  'git.pushTagsNone': '不推送',
  'git.pushTagsFollow': '关联标签 (--follow-tags)',
  'git.pushTagsAll': '全部标签 (--tags)',
  'git.pushNoVerify': '跳过钩子 (--no-verify)',
  'git.pushNoVerifyHint': '跳过 pre-push 钩子检查，仅在确认安全时使用',
  'git.pushMoreOptions': '更多推送选项',
  'git.pushMultiOk': '已成功推送 {n} 个仓库',
  'git.pushPartial': '推送完成：{ok} 成功，{fail} 失败',
  'git.pullTitle': '拉取（git pull）',
  'git.pullConfirm': '拉取',
  'git.pullBranchLabel': '远程分支',
  'git.pullBranchPh': '输入或选择分支名',
  'git.pullModeLabel': '拉取模式',
  'git.pullMode.default': '常规（merge）',
  'git.pullMode.rebase': '变基 --rebase',
  'git.pullMode.ff-only': '仅快进 --ff-only',
  'git.mergeTitle': '合并 {name} 到当前分支',
  'git.mergeSourceLabel': '源分支',
  'git.mergeModeLabel': '合并模式',
  'git.mergeMode.default': '常规（能快进则快进）',
  'git.mergeMode.ff-only': '仅快进 --ff-only（无分叉才合并）',
  'git.mergeMode.no-ff': '保留合并提交 --no-ff',
  'git.mergeMode.squash': '压缩合并 --squash（变更暂存不自动提交）',
  'git.mergeConfirm': '合并',
  'git.pmRepoLabel': '仓库',
  'git.pmFromLabel': '分支'
}

export function makeSyncTranslator(custom?: SyncTranslateFn): SyncTranslateFn {
  return (key, vars) => {
    if (custom !== undefined) return custom(key, vars)
    let text = DEFAULT_MESSAGES[key] ?? key
    if (vars !== undefined) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, v)
      }
    }
    return text
  }
}

/** 供 LaiCode 等仅实现单通道 `git_workbench_invoke` 的宿主一键构造 GitSyncBridge */
export function createSyncBridgeFromInvoke(
  invoke: (op: GitWorkbenchOp, params?: unknown, repoDir?: string) => Promise<GitWorkbenchInvokeResult>,
  copyText: (text: string) => Promise<void>,
  t?: SyncTranslateFn
): GitSyncBridge {
  const act = async (op: GitWorkbenchOp, params?: unknown, repoDir?: string) => {
    const r = await invoke(op, params, repoDir)
    return { ok: r.ok, ...(r.error !== undefined ? { error: r.error } : {}) }
  }
  return {
    getRepoStatus: async (repoDir) => {
      const r = await invoke('repoStatus', undefined, repoDir)
      return r.ok
        ? { ok: true, status: r.data as WorkbenchRepoStatus }
        : { ok: false, error: r.error ?? 'repoStatus failed' }
    },
    getPushPreview: async (opts, repoDir) => {
      const r = await invoke('pushPreview', opts, repoDir)
      return r.ok
        ? { ok: true, preview: r.data as WorkbenchPushPreview }
        : { ok: false, error: r.error ?? 'pushPreview failed' }
    },
    getCommitDetail: async (hash, repoDir) => {
      const r = await invoke('commitDetail', { hash }, repoDir)
      return r.ok
        ? { ok: true, detail: r.data as WorkbenchCommitDetail }
        : { ok: false, error: r.error ?? 'commitDetail failed' }
    },
    getCommitFileDiff: async (hash, path, repoDir) => {
      const r = await invoke('commitFileDiff', { hash, path }, repoDir)
      return r.ok
        ? { ok: true, detail: r.data as WorkbenchDiffFile }
        : { ok: false, error: r.error ?? 'commitFileDiff failed' }
    },
    fetch: (prune, repoDir) => act('fetch', { prune }, repoDir),
    push: (opts, repoDir) => act('push', opts, repoDir),
    pull: (opts, repoDir) => act('pull', opts, repoDir),
    merge: (opts, repoDir) => act('merge', opts, repoDir),
    copyText,
    ...(t !== undefined ? { t } : {})
  }
}
