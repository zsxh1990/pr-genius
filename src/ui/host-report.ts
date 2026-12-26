/**
 * 真机测试报告生成器（issue #102）。
 *
 * #102 向有真 DSH web 宿主的人征集三件事：(a) 四个界面哪些出现、(b) guard
 * 拒绝的**原文**、(c) `/pr-genius` 命令有没有输出 —— 并给了一个报告模板。
 * 手填模板容易漏版本号、漏 guard 原文（那两条恰是维护者最需要的）。本模块把
 * apply() 已经结构化记下的注册结果（describe().surfaces，issue #131）直接填进
 * **逐字一致**的模板，测试者在真宿主里调一次 `service.hostReport({...})` 就能
 * 整段贴回 issue。
 *
 * 诚实边界：勾选框来自**注册报告**，不是肉眼确认 —— 注册成功不等于渲染成功
 * （那正是 #102 要补的缺口）。所以模板后面附一段自动生成的注册明细，并明说
 * 「贴之前请肉眼核对四个面」。本文件浏览器安全：不 import 任何 node 内建。
 */
import { SURFACE_IDS } from './surfaces.ts'
import type { SurfaceReport, SurfaceReportEntry } from '../plugin-core.ts'

/** 测试者补的环境信息 —— 插件自己探测不到的那部分（#102 强调版本号必填）。 */
export interface HostReportEnv {
  /** DSH 宿主版本，如 `0.2.1-rc.3`。 */
  dshVersion?: string
  /** DSH / cordis SDK 版本。42 vs 92 keys 的 catalog 分歧靠它分辨。 */
  sdkVersion?: string
  installPath?: 'dsh plugin add' | 'cordis.patch.yml'
  hostType?: 'web' | 'other'
  /** 宿主控制台里看到的 guard 报错原文（注册报告之外的补充）。 */
  guardErrors?: readonly string[]
  /** 「anything else that looked wrong」一栏的补充。 */
  notes?: string
}

/** 模板四个勾选框 ↔ SURFACE_IDS 的对应（顺序与 #102 模板逐字一致）。 */
const SURFACE_LINES: ReadonlyArray<{ id: string; label: string }> = [
  { id: SURFACE_IDS.dashboard, label: 'sidebar footer action' },
  { id: SURFACE_IDS.advisorTab, label: 'conversation tab' },
  { id: SURFACE_IDS.advisorPanel, label: 'right-pane panel' },
  { id: SURFACE_IDS.preferences, label: 'settings' },
]

const VERSION_MISSING = '(not provided — fill in before posting; #102 reports without a version are hard to act on)'

function isRegistered(report: SurfaceReport | null, id: string): boolean {
  return report?.registered.some((e) => e.id === id) ?? false
}

/** 收集 guard / 宿主拒绝的原文：注册报告里的 refusals + 测试者补充，去重保序。 */
function collectGuardErrors(report: SurfaceReport | null, extra: readonly string[]): string[] {
  const out: string[] = []
  const push = (text: string) => {
    if (text && !out.includes(text)) out.push(text)
  }
  for (const entry of [...(report?.registered ?? []), ...(report?.failed ?? [])]) {
    for (const r of entry.refusals ?? []) push(r.error)
  }
  for (const text of extra) push(text)
  return out
}

function commandLine(report: SurfaceReport | null): string {
  if (isRegistered(report, SURFACE_IDS.command)) return 'responds'
  const failed = report?.failed.find((e) => e.id === SURFACE_IDS.command)
  if (!failed) return 'silent (no registration report — apply() has not run here)'
  return failed.reason === 'ctx.command unavailable'
    ? 'silent (ctx.command unavailable in this host)'
    : `error: ${failed.reason ?? 'unknown'}`
}

function entryDetail(e: SurfaceReportEntry): string {
  if (e.registered) return `  ${e.id}: registered seat=${e.seat ?? '(unknown)'}`
  const parts = [`  ${e.id}: FAILED reason=${e.reason ?? '(unknown)'}`]
  if (e.candidates?.length) parts.push(`    candidates: ${e.candidates.join(' | ')}`)
  if (e.unknownToTable?.length) parts.push(`    unknown_to_table: ${e.unknownToTable.join(', ')}`)
  if (e.hostRefused?.length) parts.push(`    host_refused: ${e.hostRefused.join(', ')}`)
  for (const r of e.refusals ?? []) parts.push(`    refusal (exact): ${r.error}`)
  return parts.join('\n')
}

/**
 * 生成 #102 的报告：模板逐字保留、按注册报告填好，后附注册明细。
 * `report` 为 null（apply() 没跑过 / 服务未加载）时勾选框全空并明说原因。
 */
export function formatHostReport(
  report: SurfaceReport | null,
  env: HostReportEnv = {},
  pluginVersion = 'unknown',
): string {
  const guardErrors = collectGuardErrors(report, env.guardErrors ?? [])
  const notes: string[] = []
  if (env.notes) notes.push(env.notes)
  if (!report) {
    notes.push('no surface report available — apply() has not run in this session')
  } else if (report.slotsAvailable && !report.registered.some((e) => e.id !== SURFACE_IDS.command)) {
    notes.push('empty-shell install: slots service present but no UI surface registered')
  }

  const template = [
    `DSH version: ${env.dshVersion ?? VERSION_MISSING}`,
    `DSH / cordis SDK version: ${env.sdkVersion ?? VERSION_MISSING}`,
    `install path used: ${env.installPath ?? '(dsh plugin add | cordis.patch.yml)'}`,
    `host type: ${env.hostType ?? '(web | other)'}`,
    '',
    'surfaces observed:',
    ...SURFACE_LINES.map(({ id, label }) => `  [${isRegistered(report, id) ? 'x' : ' '}] ${label}`),
    '',
    'guard errors (exact text, or "none"):',
    ...(guardErrors.length > 0 ? guardErrors.map((e) => `  ${e}`) : ['  none']),
    '',
    `/pr-genius command: ${commandLine(report)}`,
    '',
    'anything else that looked wrong:',
    ...(notes.length > 0 ? notes.map((n) => `  ${n}`) : ['  ...']),
  ].join('\n')

  const detail: string[] = [
    '',
    `--- auto-generated registration detail (pr-genius ${pluginVersion}) ---`,
  ]
  if (report) {
    detail.push(
      `expected=${report.expected} registered=${report.registered.length} ` +
        `failed=${report.failed.length} slotsAvailable=${report.slotsAvailable}`,
      ...[...report.registered, ...report.failed].map(entryDetail),
    )
  } else {
    detail.push('(no report — service not loaded or apply() not run)')
  }
  detail.push(
    'note: checkboxes and the command line above reflect apply()\'s registration ' +
      'report, not visual confirmation. Eyeball the four surfaces and the ' +
      '/pr-genius output in your host and correct the template before posting.',
  )
  return `${template}\n${detail.join('\n')}\n`
}