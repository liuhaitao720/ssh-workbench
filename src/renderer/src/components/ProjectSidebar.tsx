import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type {
  PermissionMode,
  PresetAgentConfig,
  ProjectRecord,
  TaskRecord
} from '../../../shared/types'
import {
  SIDEBAR_WIDTH_DEFAULT,
  activeMirrorDirOf,
  clampSidebarWidth,
  normalizeSidebarScope,
  useAppStore
} from '../store'
import { APP_VERSION } from '../app-info'
import { loadDefaultIsolation, persistDefaultIsolation } from '../default-isolation'
import type { DefaultIsolation } from '../default-isolation'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { useI18n } from '../i18n'
import { ProjectTree } from './ProjectTree'
import { RemoteProjectDialog } from './RemoteProjectDialog'
import { focusActiveTerminal } from './TerminalPanel'
import { TaskStatusDot } from './TaskStatusDot'
import { AgentLogo } from './AgentLogo'

/** 「最近」区块条数（S6-C）：跨项目按 lastActiveAt 取前 N */
// 2026-12-01 所有者指令（对照设计稿 4.7）：顶部「当前工作」——运行中置顶（等待答复优先）、
// 不足 5 条用最近任务补齐、随作用域过滤；原底部「最近」并入此处移除
const CURRENT_WORK_MIN = 5
const CURRENT_WORK_MAX = 10

/**
 * 左侧栏（S6 v0.3 ChatGPT 式改版 + SSH 远程模式 3.7/3.10/3.11）：
 * - 顶部操作区（A）：☰ 折叠开关 + 标题 + 打开目录；「＋ 新建任务」主按钮
 *   （当前选中项目；无选中时禁用+tooltip，定夺见 A16）+ 搜索框实时过滤项目树
 * - 最近区块（C）：搜索框下方，跨项目按 lastActiveAt 取前 5，点击开 tab
 * - 折叠图标栏（D）：48px rail（＋/🔍/项目首字母圆形标+git 角标/底部 ☰）；
 *   3.10=A：折叠态持久化（sidebarCollapsedPersist，经 setAppSettings——推翻 A17）；
 *   远程项目沿用首字母圆标+服务器归属角标（rail-server-dot）
 * - 3.7=A：右缘拖拽调宽 240–480px（拖拽中本地 state 即时反馈，松手落
 *   sidebarWidth 持久化；clamp 见 store.clampSidebarWidth）
 * - 快捷键（F）：Ctrl+N 新建 / Ctrl+F 聚焦搜索 / Ctrl+B 折叠——v2.3.0 起由快捷键注册表
 *   （shortcuts.ts，<ShortcutHost /> 分发）执行：N / F 只发 store 信号，本组件消费
 *   （见下方两个消费 effect）；「焦点在输入框 / 终端宿主内不劫持」的守卫也在注册表里
 * - 新建任务对话框（A）：自旧每项目内联 NewTaskForm 迁移（三选/git 分支逻辑不变），
 *   顶部按钮 / 项目菜单 / Ctrl+N 三入口共用；入口触发时自动展开侧栏
 */
export function ProjectSidebar() {
  const t = useI18n()
  const projects = useAppStore((s) => s.projects)
  const tasks = useAppStore((s) => s.tasks)
  const activityMap = useAppStore((s) => s.activityMap)
  const connections = useAppStore((s) => s.connections)
  const selectedProjectId = useAppStore((s) => s.selectedProjectId)
  const openProjectFlow = useAppStore((s) => s.openProjectFlow)
  // v2.0.1 侧栏作用域（用户确认原型 design/sidebar-scope-v2.html）：chips 切域，
  // 列表按域过滤；主操作随域（本机=打开目录 / 服务器=注册远程目录）
  const sidebarScope = useAppStore((s) => s.sidebarScope)
  const setSidebarScope = useAppStore((s) => s.setSidebarScope)
  // v2.1.2 ②：作用域仅项目开发管理——合法域剔除纯 SSH（旧持久化纯 ssh 域回退 all）
  const devConnections = connections.filter((c) => c.kind !== 'ssh')
  const activeScope = normalizeSidebarScope(sidebarScope, devConnections.map((c) => c.id))
  const scopeConn =
    activeScope !== 'all' && activeScope !== 'local'
      ? connections.find((c) => c.id === activeScope)
      : undefined
  /** 远程作用域 ＋ 注册对话框（2.0.2 修复：此前直调 registerRemoteProjectFlow(id, '')
   *  ——空路径在 main 侧 dirMissing 报错且返回值被丢弃，用户表象「点了没反应」；
   *  与服务器节点菜单同款：先开 RemoteProjectDialog 收路径再注册） */
  const [remoteRegisterOpen, setRemoteRegisterOpen] = useState(false)

  const selectProject = useAppStore((s) => s.selectProject)
  const openTaskAutoResume = useAppStore((s) => s.openTaskAutoResume)
  // 3.10=A 整栏折叠态持久化（消费 settings.sidebarCollapsedPersist；A17 推翻）
  const railCollapsed = useAppStore((s) => s.uiSettings.sidebarCollapsedPersist === true)
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed)
  // 3.7=A 宽度持久化（settings.sidebarWidth；拖拽中的即时值走本地 state）
  const sidebarWidthPref = useAppStore((s) => s.uiSettings.sidebarWidth)
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const sidebarWidth = dragWidth ?? clampSidebarWidth(sidebarWidthPref ?? SIDEBAR_WIDTH_DEFAULT)
  // v1.1.0 更新角标数据源（null=未检查/已是最新/检查失败）；
  // v1.3：平台不支持自动升级（linux，platformSupported=false）不亮角标——
  // 角标引导的是应用内下载/升级链路，该链路在 linux 被门禁禁用
  const appUpdateInfo = useAppStore((s) => s.appUpdateInfo)
  const hasUpdate =
    appUpdateInfo !== null && !appUpdateInfo.upToDate && appUpdateInfo.platformSupported !== false
  const openSettings = useAppStore((s) => s.openSettings)

  const [query, setQuery] = useState('')
  /** 新建对话框目标项目（null=关闭）——项目菜单入口会预选中该项目 */
  const [newTaskProjectId, setNewTaskProjectId] = useState<string | null>(null)
  const [pendingSearchFocus, setPendingSearchFocus] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  /** 3.11 悬停预览（peek）：远程项目头像悬停 400ms 后的浮层锚点（null=关） */
  const [peek, setPeek] = useState<{ projectId: string; top: number; left: number } | null>(null)
  const peekTimer = useRef<number | null>(null)
  const openPeek = (p: ProjectRecord, el: HTMLElement): void => {
    if (peekTimer.current !== null) window.clearTimeout(peekTimer.current)
    const rect = el.getBoundingClientRect()
    peekTimer.current = window.setTimeout(() => {
      setPeek({ projectId: p.id, top: rect.top, left: rect.right + 10 })
    }, 400)
  }
  const closePeek = (): void => {
    if (peekTimer.current !== null) {
      window.clearTimeout(peekTimer.current)
      peekTimer.current = null
    }
    setPeek(null)
  }
  useEffect(() => {
    // 卸载清理 peek 计时器（对齐 clickTimer 先例）
    return () => {
      if (peekTimer.current !== null) window.clearTimeout(peekTimer.current)
    }
  }, [])

  /** 三入口共用的打开动作：预选中项目 + 展开侧栏 + 开对话框（useCallback：下面消费 tick 的 effect 依赖它） */
  const openNewTask = useCallback(
    (projectId: string) => {
      selectProject(projectId)
      setSidebarCollapsed(false)
      setNewTaskProjectId(projectId)
    },
    [selectProject, setSidebarCollapsed]
  )

  // ── 3.7=A 宽度拖拽：mousedown 记起点 → mousemove 即时反馈（本地 state）→
  //    mouseup 松手一次性持久化（store 内部再去抖合并 setAppSettings 写盘）──
  const onResizerDown = (e: ReactMouseEvent<HTMLDivElement>): void => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = sidebarWidth
    const onMove = (ev: MouseEvent): void => {
      setDragWidth(clampSidebarWidth(startWidth + ev.clientX - startX))
    }
    const onUp = (ev: MouseEvent): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setDragWidth(null)
      setSidebarWidth(clampSidebarWidth(startWidth + ev.clientX - startX))
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // 折叠态点 ＋/🔍（或 Ctrl+N/F）先展开再落对应动作——展开后的下一帧聚焦搜索框
  useEffect(() => {
    if (!railCollapsed && pendingSearchFocus) {
      searchRef.current?.focus()
      setPendingSearchFocus(false)
    }
  }, [railCollapsed, pendingSearchFocus])

  // ── v2.3.0：页面级快捷键（注册表）与命令面板只发 store 信号，这里消费——它们碰不到侧栏的
  //    局部状态（对话框开合 / 待聚焦标记）。两个 effect 都只对「挂载之后的变化」动作：SSH 视图期间
  //    本侧栏是卸载的，那时发出的请求会留在 store 里，回到开发视图时不该突然弹出对话框或抢焦点 ──

  // 「新建任务」请求（Ctrl+N / 命令面板同源）：按请求里的项目开对话框——与原局部 Ctrl+N
  // 闭包同一条件（目标项目存在）、同一动作（openNewTask：选中 + 展开 + 开对话框）
  const newTaskTick = useAppStore((s) => s.newTaskRequest?.tick ?? 0)
  const seenNewTaskTick = useRef(newTaskTick)
  useEffect(() => {
    if (seenNewTaskTick.current === newTaskTick) return
    seenNewTaskTick.current = newTaskTick
    const projectId = useAppStore.getState().newTaskRequest?.projectId ?? null
    if (
      projectId !== null &&
      useAppStore.getState().projects.some((p) => p.id === projectId)
    ) {
      openNewTask(projectId)
    }
  }, [newTaskTick, openNewTask])

  // 「聚焦侧栏搜索」请求（Ctrl+F）：与原 Ctrl+F 同一两拍——先展开侧栏，展开后的下一帧聚焦搜索框
  // （聚焦落在上面的 pendingSearchFocus effect 里）
  const searchFocusTick = useAppStore((s) => s.sidebarSearchFocusTick)
  const seenSearchFocusTick = useRef(searchFocusTick)
  useEffect(() => {
    if (seenSearchFocusTick.current === searchFocusTick) return
    seenSearchFocusTick.current = searchFocusTick
    setSidebarCollapsed(false)
    setPendingSearchFocus(true)
  }, [searchFocusTick, setSidebarCollapsed])

  // 「最近」区块数据（C）：跨项目 lastActiveAt 前 5（含项目名后缀）——
  // find 返回 undefined（非 null）——判 undefined，孤儿任务过滤掉；
  // 同 lastActiveAt 以 id 定序（评审 F8：不依赖 V8 稳定排序的数组序巧合）
  // 作用域项目集（与 ProjectTree 的 scope 口径一致）：顶栏列表随「当前服务器」过滤
  const scopeProjects = useMemo(() => {
    if (activeScope === 'all') return projects
    if (activeScope === 'local') return projects.filter((p) => p.connectionId === undefined)
    return projects.filter((p) => p.connectionId === activeScope)
  }, [projects, activeScope])

  const currentWork = useMemo(() => {
    const ids = new Set(scopeProjects.map((p) => p.id))
    const pairs = tasks
      .map((task) => ({ task, project: projects.find((p) => p.id === task.projectId) }))
      .filter(
        (x): x is { task: TaskRecord; project: ProjectRecord } =>
          x.project !== undefined && ids.has(x.task.projectId)
      )
    const running = pairs
      .filter((x) => x.task.status === 'running')
      .sort(
        (a, b) =>
          Number(activityMap[b.task.id] === 'awaiting') - Number(activityMap[a.task.id] === 'awaiting') ||
          Date.parse(b.task.lastActiveAt) - Date.parse(a.task.lastActiveAt) ||
          (a.task.id < b.task.id ? -1 : 1)
      )
    const fill = pairs
      .filter((x) => x.task.status !== 'running')
      .sort(
        (a, b) =>
          Date.parse(b.task.lastActiveAt) - Date.parse(a.task.lastActiveAt) ||
          (a.task.id < b.task.id ? -1 : 1)
      )
    const target = Math.min(CURRENT_WORK_MAX, Math.max(CURRENT_WORK_MIN, running.length))
    return { runningCount: running.length, rows: [...running, ...fill].slice(0, target) }
  }, [tasks, projects, scopeProjects, activityMap])

  const newTaskProject = projects.find((p) => p.id === newTaskProjectId) ?? null

  return (
    <>
      {/* 折叠双态保挂载（评审 F2）：rail 与展开态都常驻 DOM，display 切换——
          Ctrl+B 折叠不再卸载整棵树丢草稿/组折叠态/菜单开合（对齐 v0.1.2 F5 保护） */}
      <aside
        className="sidebar-rail"
        aria-label={t('sidebar.collapsed')}
        aria-hidden={!railCollapsed}
        style={railCollapsed ? undefined : { display: 'none' }}
      >
          <button
            type="button"
            className="rail-btn"
            title={t('sidebar.searchExpand')}
            onClick={() => {
              setSidebarCollapsed(false)
              setPendingSearchFocus(true)
            }}
          >
            🔍
          </button>
          {/* rail 零项目引导（评审 F14）：折叠态也保留"打开目录"入口 */}
          <button
            type="button"
            className="rail-btn"
            title={t('sidebar.openDir')}
            onClick={() => void openProjectFlow()}
          >
            📂
          </button>
          <div className="rail-projects">
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className={p.id === selectedProjectId ? 'rail-avatar selected' : 'rail-avatar'}
                data-project-id={p.id}
                data-remote={p.connectionId !== undefined ? '1' : undefined}
                title={
                  p.connectionId !== undefined
                    ? `${p.name} · ${connections.find((c) => c.id === p.connectionId)?.name ?? ''}`
                    : p.name
                }
                onClick={() => {
                  selectProject(p.id)
                  setSidebarCollapsed(false)
                }}
                /* 3.11 悬停预览（peek）：远程项目头像悬停 400ms → 浮层看服务器归属与任务状态 */
                onMouseEnter={(e) => {
                  if (p.connectionId !== undefined) openPeek(p, e.currentTarget)
                }}
                onMouseLeave={closePeek}
              >
                {initialsOf(p.name)}
                {p.isGit && <span className="rail-git-dot" title={t('sidebar.gitProject')} />}
                {/* 3.10 备注落地：rail 上远程项目=首字母圆标+服务器归属角标 */}
                {p.connectionId !== undefined && (
                  <span
                    className="rail-server-dot"
                    title={connections.find((c) => c.id === p.connectionId)?.name ?? ''}
                  />
                )}
              </button>
            ))}
          </div>
          {/* v0.5③ Skills；v0.9 设置——置 ☰ 上方；v1.2.1 起删除 ⓘ（关于并入设置中心左栏，
              无需独立入口）。v1.2.2 图标改为内联 SVG（用户指令：常用风格、易识别、
              比原先的 emoji 大）——线宽 1.8 的 stroke 图标对齐主流 UI 图标观感，
              双主题经 currentColor 自动适配 */}
          <button
            type="button"
            className="rail-btn"
            title={t('sidebar.settings')}
            data-icon="settings"
            onClick={() => openSettings()}
          >
            <IconSettings />
          </button>
          <button
            type="button"
            className="rail-btn rail-expand"
            title={t('sidebar.expand')}
            onClick={() => setSidebarCollapsed(false)}
          >
            ☰
          </button>
        </aside>
        {/* ── 展开态：头部 + 顶部操作区 + 最近 + 项目树（双态保挂载，display 切换） ── */}
        <aside
          className="sidebar"
          aria-hidden={railCollapsed}
          style={{
            ...(railCollapsed ? { display: 'none' as const } : {}),
            width: `${sidebarWidth}px`
          }}
        >
          {/* 3.7=A 宽度拖拽手柄：右缘 4px 热区（css :hover 高亮），拖拽改宽 240–480 */}
          <div className="sidebar-resizer" role="separator" aria-orientation="vertical" onMouseDown={onResizerDown} />
          {/* v1.2.1 用户指令：版本号改为纯文本（不再开弹窗）；Skills / 设置
              两个入口收敛为图标按钮，紧跟版本号之后——头部一行解决，不再单独占
              「Skills | 设置」一整行（腾出的空间给项目树）。
              ⓘ 已删除（用户指令：只保留 Skills 和设置两个）——关于仍在设置左栏末项。 */}
          <div className="sidebar-header">
            <div className="sidebar-title-row">
              <h1>SSH Workbench</h1>
              <span className="version-text" title={t('sidebar.versionTitle', { version: APP_VERSION })}>
                v{APP_VERSION}
                {/* v1.1.0 有新版本角标（启动静默检查/手动检查落 store） */}
                {hasUpdate && (
                  <span
                    className="ver-update-dot"
                    title={t('sidebar.newVersion', { version: appUpdateInfo.latest })}
                  />
                )}
              </span>
              <span className="sidebar-icon-group">
                <button
                  type="button"
                  className="btn-icon"
                  title={t('sidebar.settings')}
                  aria-label={t('sidebar.settings')}
                  data-icon="settings"
                  onClick={() => openSettings()}
                >
                  <IconSettings />
                </button>
              </span>
            </div>
          </div>
          {/* v2.0.1 作用域 chips：全部/本机/各服务器（连接状态点+域内计数）；
              v2.1.2 ②：仅开发连接——纯 SSH 不出现（管理在 SSH 视图） */}
          <div className="scope-chips" role="group" aria-label={t('sidebar.scopeAria')} data-testid="sidebar-scope-chips">
            <button
              type="button"
              aria-pressed={activeScope === 'all'}
              className={`sb-chip${activeScope === 'all' ? ' on' : ''}`}
              onClick={() => setSidebarScope('all')}
            >
              {t('sidebar.scopeAll')} <span className="n">{projects.length}</span>
            </button>
            <button
              type="button"
              aria-pressed={activeScope === 'local'}
              className={`sb-chip${activeScope === 'local' ? ' on' : ''}`}
              onClick={() => setSidebarScope('local')}
            >
              {t('sidebar.scopeLocal')}{' '}
              <span className="n">{projects.filter((p) => p.connectionId === undefined).length}</span>
            </button>
            {devConnections.map((c) => {
              const st = useAppStore.getState().connectionStates[c.id]?.state
              const n = projects.filter((p) => p.connectionId === c.id).length
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={activeScope === c.id}
                  className={`sb-chip${activeScope === c.id ? ' on' : ''}`}
                  data-testid={`sb-chip-${c.id}`}
                  onClick={() => setSidebarScope(c.id)}
                >
                  <span className="sb-chip-dot" data-state={st ?? 'offline'} />
                  {c.name} <span className="n">{n}</span>
                </button>
              )
            })}
          </div>
          <div className="sidebar-actions">
            <div className="sidebar-dir-row">
              {scopeConn !== undefined ? (
                <button
                  type="button"
                  className="btn primary dir-icon-btn"
                  title={t('sidebar.registerRemote', { name: scopeConn.name })}
                  aria-label={t('sidebar.registerRemote', { name: scopeConn.name })}
                  onClick={() => setRemoteRegisterOpen(true)}
                  data-testid="btn-register-remote"
                >
                  ＋
                </button>
              ) : (
                <button
                  type="button"
                  className="btn dir-icon-btn"
                  title={t('sidebar.openDir')}
                  aria-label={t('sidebar.openDir')}
                  onClick={() => void openProjectFlow()}
                >
                  📁
                </button>
              )}
              <input
                ref={searchRef}
                className="search-input"
                type="text"
                placeholder={t('sidebar.searchPlaceholder')}
                aria-label={t('sidebar.searchAria')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          {/* 2026-12-01 所有者指令：顶部「当前工作」（运行中置顶/不足 5 补最近/随作用域）；
              搜索态隐藏（评审 F5：搜索聚焦树内结果，顶栏与词无关属噪音） */}
          {query.trim() === '' && currentWork.rows.length > 0 && (
            <div className="run-block" data-testid="current-work">
              <div className="run-title" title={t('sidebar.currentWorkHint')}>
                {t('sidebar.currentWork')}
                <span className="run-count">{currentWork.runningCount}</span>
              </div>
              <ul className="recent-list">
                {currentWork.rows.map(({ task, project }) => {
                  // 2026-12-01：当前工作记录与任务树同样区分 agent CLI（文案即完整类型，不靠颜色）
                  const agentId = task.agentId ?? 'claude'
                  const agentLabel =
                    agentId === 'codebuddy'
                      ? t('tree.agentCodebuddy')
                      : agentId === 'claude'
                        ? t('tree.agentClaude')
                        : agentId
                  return (
                    <li key={task.id} data-current-work-id={task.id}>
                      <button
                        type="button"
                        className="recent-row"
                        title={`${task.name} · ${project.name} · ${task.cwd}`}
                        onClick={() => openTaskAutoResume(task.id)}
                      >
                        <TaskStatusDot task={task} />
                        <span className="recent-name">{task.name}</span>
                        <span
                          className="agent-chip"
                          data-agent={agentId}
                          data-testid="current-work-agent-badge"
                          aria-label={t('tree.agentBadgeTitle', { name: agentLabel })}
                          title={t('tree.agentBadgeTitle', { name: agentLabel })}
                        >
                          <AgentLogo agentId={agentId} size={12} />
                        </span>
                        <span className="recent-project">{project.name}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
          <ProjectTree query={query} onNewTask={openNewTask} scope={activeScope} />
          {projects.length === 0 && (
            <div className="sidebar-empty">{t('sidebar.empty')}</div>
          )}
        </aside>
        {newTaskProject && (
          <NewTaskDialog
            project={newTaskProject}
            onClose={() => {
              setNewTaskProjectId(null)
              // v0.4.3 焦点管理③：对话框关闭把键盘焦点还给活跃终端
              focusActiveTerminal()
            }}
            onCreated={() => setQuery('')} /* 评审 F4：过滤态创建的任务立即可见——清搜索词 */
          />
        )}
        {/* 远程作用域 ＋ 注册（2.0.2 修复）：预选当前作用域连接，与服务器节点菜单同款对话框 */}
        {remoteRegisterOpen && scopeConn !== undefined && (
          <RemoteProjectDialog
            presetConnectionId={scopeConn.id}
            onClose={() => setRemoteRegisterOpen(false)}
          />
        )}
        {peek !== null && (
          <RailPeek projectId={peek.projectId} top={peek.top} left={peek.left} onClose={closePeek} />
        )}
    </>
  )
}

/**
 * 3.11 悬停预览（peek）：折叠 rail 上远程项目头像悬停 → 浮层显示服务器归属 +
 * 该项目任务状态点（最多 5 条，按最近活跃）。portal 挂 body；离开头像/浮层关闭。
 */
function RailPeek({
  projectId,
  top,
  left,
  onClose
}: {
  projectId: string
  top: number
  left: number
  onClose: () => void
}) {
  const tr = useI18n()
  const project = useAppStore((s) => s.projects.find((p) => p.id === projectId))
  const connections = useAppStore((s) => s.connections)
  // 注意选择器须返回稳定引用：tasks 取原数组，过滤在渲染期做（新建数组会无限重渲）
  const tasks = useAppStore((s) => s.tasks)
  if (project === undefined) return null
  const server = connections.find((c) => c.id === project.connectionId)
  const list = tasks
    .filter((t) => t.projectId === projectId)
    .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
    .slice(0, 5)
  return createPortal(
    <div className="rail-peek" style={{ top, left }} role="tooltip" onMouseLeave={onClose}>
      <div className="rail-peek-title">{project.name}</div>
      {server !== undefined && <div className="rail-peek-server">{server.name}</div>}
      {list.length === 0 ? (
        <div className="rail-peek-empty">{tr('tree.noTasks')}</div>
      ) : (
        list.map((t) => (
          <div key={t.id} className="rail-peek-task">
            <TaskStatusDot task={t} />
            <span className="rail-peek-task-name">{t.name}</span>
          </div>
        ))
      )}
    </div>,
    document.body
  )
}

/** rail 头像缩写：去空白取前两字（中文名两字内/英文名取首两字母） */
function initialsOf(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, 2)
}

// ── v1.2.2 侧栏图标（内联 SVG，stroke=currentColor 双主题自适配） ──────────
// 用户指令：简单、显眼、常用风格、易识别。取 Lucide/Feather 线型图标（业界通用形）：
// Skills=拼图块（沿用"skill=能力模块"的既有心智）；Settings=齿轮（全球通用语义）。
// 原 emoji（🧩⚙）在各平台渲染大小不一、Windows 下偏小且彩色抢焦点——统一线型更稳。

/** 拼图块（Lucide puzzle 图形，尺寸 16px、线宽 1.8） */

/** 齿轮（Lucide settings 形，尺寸 16px、线宽 1.8） */
function IconSettings() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

// ── P1 新建任务：agent CLI 选择（claude 缺省；codebuddy 仅本地，远程=禁用） ──
type AgentChoice = 'claude' | 'codebuddy' | 'agy'

function AgentPick({
  value,
  onChange,
  remote
}: {
  value: AgentChoice
  onChange: (v: AgentChoice) => void
  remote: boolean
}): React.JSX.Element {
  return (
    <div className="agent-pick" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0' }}>
      <span style={{ fontSize: 11, color: 'var(--text-4)' }}>CLI</span>
      <button
        type="button"
        className={`btn small${value === 'claude' ? ' primary' : ''}`}
        aria-pressed={value === 'claude'}
        onClick={() => onChange('claude')}
      >
        Claude Code
      </button>
      <button
        type="button"
        className={`btn small${value === 'codebuddy' ? ' primary' : ''}`}
        aria-pressed={value === 'codebuddy'}
        title={remote ? 'CodeBuddy Code（远程平台 Auth 在 VM 侧完成）' : 'CodeBuddy Code（平台 Auth）'}
        onClick={() => onChange('codebuddy')}
      >
        CodeBuddy
      </button>
      <button
        type="button"
        className={`btn small${value === 'agy' ? ' primary' : ''}`}
        aria-pressed={value === 'agy'}
        title="Antigravity CLI（agy；--project 隔离会话，无待答复状态灯）"
        onClick={() => onChange('agy')}
      >
        Antigravity
      </button>
    </div>
  )
}

// ── 新建任务对话框（v2.6 单阶段改版，设计 multi-agent-orchestration-v1.html 页2） ──
// 预置 Agent 卡片直选（模型/权限常驻直显，默认带出预置值）+ Git 隔离段选
// （取消两阶段：上次选择持久化仅做段选高亮，点「新建任务」直接创建）。
// 预置列表为空（读取失败/被清空）→ 回退旧形态：AgentPick + 跳过权限勾选。

function NewTaskDialog({
  project,
  onClose,
  onCreated
}: {
  project: ProjectRecord
  onClose: () => void
  /** 创建成功回调（评审 F4：调用方借此清搜索词，保新任务在树中立即可见） */
  onCreated?: () => void
}) {
  const createTaskFlow = useAppStore((s) => s.createTaskFlow)
  const openSettings = useAppStore((s) => s.openSettings)
  const connections = useAppStore((s) => s.connections)
  const t = useI18n()
  // v2.8 模式 L（§14，决议⑦）：仅连接开启模式 L 且已建镜像时默认本机 agent；
  // 任务级可选模式 R（远端主机就地 agent）
  const isMirror = activeMirrorDirOf(connections, project) !== undefined
  const [devMode, setDevMode] = useState<'local' | 'remote'>('local')
  const [name, setName] = useState('')
  /** 预置档案（null=加载中）；远程项目读 VM ~/.cwb/presets.json */
  const [presets, setPresets] = useState<PresetAgentConfig[] | null>(null)
  const [presetId, setPresetId] = useState('')
  /** 任务级模型（''=跟随 cc-switch / CLI·网关默认；选预置时带出 defaultModel） */
  const [model, setModel] = useState('')
  /** 任务级权限模式（预置带出，可改档） */
  const [perm, setPerm] = useState<PermissionMode>('default')
  /** 隔离段选（v0.9⑦ 持久化沿用：高亮上次选择，单阶段直接创建） */
  const [isolation, setIsolation] = useState<DefaultIsolation>(() => loadDefaultIsolation())
  // 无预置回退态（旧数据零迁移）
  const defaultAgentId = useAppStore((s) => s.uiSettings.defaultAgentId)
  const [agentId, setAgentId] = useState<AgentChoice>(
    defaultAgentId === 'codebuddy' || defaultAgentId === 'agy' ? defaultAgentId : 'claude'
  )
  const [skipPerms, setSkipPerms] = useState(false)

  // A1：document 级 Escape——统一走 useEscapeClose
  useEscapeClose(onClose)

  useEffect(() => {
    let alive = true
    // 切换 devMode/连接作用域时先清空上一 scope 的预置，防止异步加载窗口内把旧 scope presetId 带入新任务
    setPresets(null)
    setPresetId('')
    setModel('')
    setPerm('default')
    // 预置作用域跟随模式：模式 L（镜像+本机）→ undefined 读本机；模式 R → 远端清单
    const scope = isMirror && devMode === 'local' ? undefined : project.connectionId
    window.cwb
      .listPresets(scope)
      .then((s) => {
        if (!alive) return
        setPresets(s.presets)
        const def = s.presets.find((p) => p.isDefault === true) ?? s.presets[0]
        if (def !== undefined) {
          setPresetId(def.id)
          setModel(def.defaultModel ?? '')
          setPerm(def.permissionMode)
        }
      })
      .catch(() => {
        if (alive) setPresets([])
      })
    return () => {
      alive = false
    }
  }, [isMirror, devMode, project.connectionId])

  const selPreset = presets?.find((p) => p.id === presetId)
  const enabledModels =
    selPreset !== undefined
      ? selPreset.models.filter((m) => !(selPreset.disabledModels ?? []).includes(m))
      : []

  const pickPreset = (p: PresetAgentConfig): void => {
    setPresetId(p.id)
    setModel(p.defaultModel ?? '')
    setPerm(p.permissionMode)
  }

  const create = (iso: DefaultIsolation): void => {
    const trimmed = name.trim()
    if (!trimmed) return
    persistDefaultIsolation(iso) // 记住用户点过的选项（下次段选高亮）
    onClose()
    onCreated?.()
    // v2.8 任务级模式：镜像项目 + 模式 R → routeMode:'remote'（路由侧 connectionIdOfTask 同判）
    const route = isMirror && devMode === 'remote' ? { routeMode: 'remote' as const } : {}
    if (selPreset !== undefined) {
      void createTaskFlow(project.id, trimmed, {
        isolation: iso,
        presetId: selPreset.id,
        permissionMode: perm,
        ...(model !== '' ? { model } : {}),
        ...route
      })
    } else {
      // 回退态：缺省 claude 不入参（旧调用面逐字节不变）
      void createTaskFlow(project.id, trimmed, {
        isolation: iso,
        ...(agentId === 'claude' ? {} : { agentId }),
        ...(skipPerms ? { skipPermissions: true } : {}),
        ...route
      })
    }
  }

  const permsForCli: ReadonlyArray<{ v: PermissionMode; k: 'perm.default' | 'perm.auto' | 'perm.plan' | 'perm.bypass' | 'perm.bypassShort' }> =
    selPreset?.cli === 'claude'
      ? [
          { v: 'default', k: 'perm.default' },
          { v: 'auto', k: 'perm.auto' },
          { v: 'plan', k: 'perm.plan' },
          { v: 'bypass', k: 'perm.bypass' }
        ]
      : selPreset?.cli === 'codebuddy'
        ? [
            { v: 'default', k: 'perm.default' },
            { v: 'bypass', k: 'perm.bypassShort' }
          ]
        : selPreset?.cli === 'agy'
          ? [
              { v: 'default', k: 'perm.default' },
              { v: 'bypass', k: 'perm.bypass' }
            ]
          : []

  const cliLabel = (cli: PresetAgentConfig['cli']): string =>
    cli === 'claude' ? 'Claude Code' : cli === 'codebuddy' ? 'CodeBuddy' : 'Antigravity'

  return (
    // 评审 F11：遮罩空白点击 + Escape 关闭
    <div
      className="dialog-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="dialog" role="dialog" aria-label={t('newTask.aria')}>
        <p className="dialog-title">{t('newTask.title', { project: project.name })}</p>
        {/* v2.8 任务级开发模式段选（仅镜像项目；默认模式 L 本机镜像） */}
        {isMirror && (
          <div className="nt-iso-block">
            <p className="nt-iso-label">{t('newTask.modeLabel')}</p>
            <div className="nt-iso-seg" role="radiogroup" aria-label={t('newTask.modeLabel')} data-testid="nt-mode-seg">
              <button
                type="button"
                role="radio"
                aria-checked={devMode === 'local'}
                className={devMode === 'local' ? 'btn on' : 'btn'}
                onClick={() => setDevMode('local')}
              >
                {t('newTask.modeLocal')}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={devMode === 'remote'}
                className={devMode === 'remote' ? 'btn on' : 'btn'}
                onClick={() => setDevMode('remote')}
              >
                {t('newTask.modeRemote')}
              </button>
            </div>
            <p className="dialog-hint">
              {devMode === 'local' ? t('newTask.mirrorHint') : t('newTask.mirrorRemoteHint')}
            </p>
          </div>
        )}
        <input
          className="new-task-input"
          autoFocus
          placeholder={t('newTask.namePlaceholder')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') create(project.isGit ? isolation : 'shared')
          }}
        />
        {presets === null ? (
          <p className="dialog-hint">{t('common.detecting')}</p>
        ) : presets.length === 0 ? (
          <>
            <AgentPick
              value={agentId}
              onChange={setAgentId}
              remote={
                (isMirror ? devMode === 'remote' : true) &&
                project.connectionId !== undefined &&
                project.connectionId !== ''
              }
            />
            {agentId === 'agy' && <p className="dialog-hint">{t('newTask.agyHint')}</p>}
            <label className="dialog-check dialog-check-danger" title={t('sidebar.skipPermsTitle')}>
              <input type="checkbox" checked={skipPerms} onChange={(e) => setSkipPerms(e.target.checked)} />
              {t('sidebar.skipPermsLabel')}
            </label>
          </>
        ) : (
          <>
            <p className="dialog-hint">
              {t('newTask.presetLabel')}
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  openSettings('agents')
                  onClose()
                }}
              >
                {t('newTask.managePresets')}
              </button>
            </p>
            <div className="nt-presets" data-testid="nt-presets">
              {presets.map((p) => {
                const on = p.id === presetId
                const pEnabled = p.models.filter((m) => !(p.disabledModels ?? []).includes(m))
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={on ? 'nt-agent-item active' : 'nt-agent-item'}
                    data-testid={`nt-preset-${p.id}`}
                    aria-pressed={on}
                    onClick={() => pickPreset(p)}
                  >
                    <span className="nt-agent-main">
                      <span className="nt-agent-name">
                        <span className="preset-dot" data-cli={p.cli} />
                        {p.name}
                        {p.isDefault === true && (
                          <span className="preset-badge def">{t('newTask.presetBadgeDefault')}</span>
                        )}
                      </span>
                      <span className="nt-agent-meta">
                        {p.cli === 'claude'
                          ? p.providerSource === 'cc-switch'
                            ? t('newTask.presetBadgeCc')
                            : t('newTask.presetBadgeCustom')
                          : t('newTask.presetBadgePlatform')}
                        {' · '}
                        {cliLabel(p.cli)}
                        {p.defaultModel !== undefined && p.defaultModel !== '' && (
                          <>
                            {' · '}
                            {p.defaultModel}
                          </>
                        )}
                        {' · '}
                        {t('newTask.presetWindowTag', { k: Math.round(p.contextWindowTokens / 1000) })}
                        {pEnabled.length > 0 && pEnabled.length !== p.models.length
                          ? ` · ${t('preset.colEnable')} ${pEnabled.length}/${p.models.length}`
                          : ''}
                      </span>
                    </span>
                    <span className={on ? 'nt-pick on' : 'nt-pick'}>
                      {on ? t('newTask.presetSelected') : t('newTask.presetPick')}
                    </span>
                  </button>
                )
              })}
            </div>

            {/* 模型 / 权限常驻直显（修订点②：取消折叠） */}
            <div className="nt-direct-bar" data-testid="nt-direct-bar">
              <div className="nt-direct-row">
                <label className="nt-direct-label" htmlFor="cwb-nt-model">
                  {t('newTask.modelLabel')}
                </label>
                <div className="nt-direct-control">
                  <select
                    id="cwb-nt-model"
                    className="settings-select"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                  >
                    <option value="">
                      {selPreset !== undefined &&
                      selPreset.cli === 'claude' &&
                      selPreset.providerSource === 'cc-switch'
                        ? t('newTask.modelFollowCc')
                        : t('newTask.modelFollowCli')}
                    </option>
                    {enabledModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <span className="nt-direct-hint">{t('newTask.modelHint')}</span>
                </div>
              </div>
              <div className="nt-direct-row">
                <label className="nt-direct-label" htmlFor="cwb-nt-perm">
                  {t('newTask.permLabel')}
                </label>
                <div className="nt-direct-control">
                  <select
                    id="cwb-nt-perm"
                    className="settings-select"
                    value={perm}
                    onChange={(e) => setPerm(e.target.value as PermissionMode)}
                  >
                    {permsForCli.map((x) => (
                      <option key={x.v} value={x.v}>
                        {t(x.k)}
                      </option>
                    ))}
                  </select>
                  <span className="nt-direct-hint">{t('newTask.permHint')}</span>
                </div>
              </div>
              {selPreset?.cli === 'agy' && <p className="dialog-hint">{t('newTask.agyHint')}</p>}
            </div>
          </>
        )}

        {/* Git 隔离段选（仅 git 项目；单阶段直接创建） */}
        {project.isGit && (
          <div className="nt-iso-block">
            <p className="nt-iso-label">{t('newTask.isoLabel')}</p>
            <div className="nt-iso-seg" role="radiogroup" aria-label={t('newTask.isoLabel')} data-testid="nt-iso-seg">
              <button
                type="button"
                role="radio"
                aria-checked={isolation === 'worktree'}
                className={isolation === 'worktree' ? 'btn on' : 'btn'}
                onClick={() => setIsolation('worktree')}
              >
                {t('newTask.isoWorktree')}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={isolation === 'shared'}
                className={isolation === 'shared' ? 'btn on' : 'btn'}
                onClick={() => setIsolation('shared')}
              >
                {t('newTask.isoShared')}
              </button>
            </div>
            <p className="dialog-hint">{t('newTask.isolationHint')}</p>
          </div>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn primary"
            data-testid="nt-create"
            onClick={() => create(project.isGit ? isolation : 'shared')}
          >
            {t('newTask.create')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('newTask.cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
