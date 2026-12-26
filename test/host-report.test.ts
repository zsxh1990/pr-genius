/**
 * 真机测试报告（issue #102）：模板逐字一致 + 注册结果正确填入 + guard 原文。
 *
 * 两层：
 *   1. formatHostReport 纯函数 —— 模板形状、勾选映射、原文去重、缺版本提示；
 *   2. applyWith 集成回归 —— 命令面必须**有输出**（旧写法返回 undefined，
 *      用户侧是 silence，正是 #102 (c) 问的形状）、action 挂不上不得假报
 *      registered、宿主拒绝的原文必须进结构化报告。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import {
  applyWith,
  formatHostReport,
  type PrGeniusService,
  type SurfaceReport,
  type SurfaceReportEntry,
} from '../src/plugin-core.ts'
import { parseConfig } from '../src/config.ts'
import { resolveKbRoot } from '../src/kb.ts'
import { SURFACE_IDS } from '../src/ui/surfaces.ts'

const GUARD_TEXT =
  'service "slots" is not declared by your plugin. Declare it on the plugin you return: ' +
  "{ inject: ['slots', …], apply(ctx) { … } }"

function entry(id: string, registered: boolean, extra: Partial<SurfaceReportEntry> = {}): SurfaceReportEntry {
  return { id, registered, ...extra }
}

function fullReport(): SurfaceReport {
  return {
    expected: 5,
    registered: [
      entry(SURFACE_IDS.dashboard, true, { seat: 'sidebar.footer.action' }),
      entry(SURFACE_IDS.advisorTab, true, { seat: 'conversation.view' }),
      entry(SURFACE_IDS.advisorPanel, true, { seat: 'sidebar.right.pane.tab' }),
      entry(SURFACE_IDS.preferences, true, { seat: 'settings.section' }),
      entry(SURFACE_IDS.command, true, { seat: 'ctx.command' }),
    ],
    failed: [],
    slotsAvailable: true,
  }
}

describe('formatHostReport: the #102 template, verbatim and filled', () => {
  it('keeps every template line from the issue', () => {
    const text = formatHostReport(fullReport(), {
      dshVersion: '0.2.1-rc.3',
      sdkVersion: '0.2.1-rc.3',
      installPath: 'dsh plugin add',
      hostType: 'web',
    })
    for (const line of [
      'DSH version: 0.2.1-rc.3',
      'DSH / cordis SDK version: 0.2.1-rc.3',
      'install path used: dsh plugin add',
      'host type: web',
      'surfaces observed:',
      '  [x] sidebar footer action',
      '  [x] conversation tab',
      '  [x] right-pane panel',
      '  [x] settings',
      'guard errors (exact text, or "none"):',
      '  none',
      '/pr-genius command: responds',
      'anything else that looked wrong:',
    ]) {
      assert.ok(text.includes(line), `template line missing: ${JSON.stringify(line)}`)
    }
  })

  it('checks only the surfaces that registered; failures stay unchecked with exact refusal text', () => {
    const report = fullReport()
    report.registered = report.registered.filter((e) => e.id !== SURFACE_IDS.advisorPanel)
    report.failed.push(entry(SURFACE_IDS.advisorPanel, false, {
      candidates: ['sidebar.right.pane.tab', 'details'],
      reason: 'the host refused every candidate slot we know',
      hostRefused: ['sidebar.right.pane.tab', 'details'],
      refusals: [
        { slot: 'sidebar.right.pane.tab', error: GUARD_TEXT },
        { slot: 'details', error: 'slot details is not in this host\'s catalog' },
      ],
    }))
    const text = formatHostReport(report)
    assert.ok(text.includes('  [ ] right-pane panel'))
    assert.ok(text.includes('  [x] sidebar footer action'))
    assert.ok(text.includes(`  ${GUARD_TEXT}`), 'exact guard text must appear verbatim')
    assert.ok(text.includes("slot details is not in this host's catalog"))
    assert.ok(text.includes('host_refused: sidebar.right.pane.tab, details'))
  })

  it('dedupes guard errors and merges tester-supplied ones, keeping order', () => {
    const report = fullReport()
    report.failed.push(entry(SURFACE_IDS.advisorPanel, false, {
      refusals: [{ slot: 'details', error: GUARD_TEXT }],
    }))
    const text = formatHostReport(report, { guardErrors: [GUARD_TEXT, 'another exact error'] })
    const templatePart = text.split('--- auto-generated registration detail')[0]
    assert.equal(templatePart.split(GUARD_TEXT).length - 1, 1, 'duplicate guard text must be collapsed')
    assert.ok(text.includes('  another exact error'))
  })

  it('marks missing versions loudly — #102 reports without a version are hard to act on', () => {
    const text = formatHostReport(fullReport())
    assert.match(text, /DSH version: \(not provided/)
    assert.match(text, /DSH \/ cordis SDK version: \(not provided/)
    assert.ok(text.includes('install path used: (dsh plugin add | cordis.patch.yml)'))
    assert.ok(text.includes('host type: (web | other)'))
  })

  it('a null report leaves every box unchecked and says why', () => {
    const text = formatHostReport(null)
    for (const label of ['sidebar footer action', 'conversation tab', 'right-pane panel', 'settings']) {
      assert.ok(text.includes(`  [ ] ${label}`))
    }
    assert.ok(text.includes('/pr-genius command: silent'))
    assert.ok(text.includes('no surface report available'))
  })

  it('flags the empty-shell shape (slots present, zero UI surfaces) in the notes', () => {
    const report: SurfaceReport = {
      expected: 5,
      registered: [entry(SURFACE_IDS.command, true, { seat: 'ctx.command' })],
      failed: [entry(SURFACE_IDS.dashboard, false, { reason: 'the host refused every candidate slot we know' })],
      slotsAvailable: true,
    }
    const text = formatHostReport(report)
    assert.ok(text.includes('empty-shell install'))
    assert.ok(text.includes('/pr-genius command: responds'), 'command success must not mask the UI failure')
  })

  it('command failure reasons surface on the command line', () => {
    const report = fullReport()
    report.registered = report.registered.filter((e) => e.id !== SURFACE_IDS.command)
    report.failed.push(entry(SURFACE_IDS.command, false, { reason: 'ctx.command unavailable' }))
    assert.ok(formatHostReport(report).includes('/pr-genius command: silent (ctx.command unavailable in this host)'))
    report.failed[0] = entry(SURFACE_IDS.command, false, { reason: 'registration exploded' })
    assert.ok(formatHostReport(report).includes('/pr-genius command: error: registration exploded'))
  })
})

// ── applyWith 集成回归 ────────────────────────────────────────────────────

interface FakeHostOpts {
  slots?: { inject: (slot: string, factory: () => unknown) => () => void; register: (def: unknown, comp: unknown) => () => void }
  command?: (name: string) => { action?: (fn: () => unknown) => unknown }
}

/** 普通对象宿主 + ctx.get 探测口；provide 截下服务实例供断言。 */
function fakeHost(opts: FakeHostOpts = {}) {
  let service: PrGeniusService | null = null
  const warns: string[] = []
  const logger = {
    info: () => {},
    warn: (...a: unknown[]) => warns.push(a.map(String).join(' ')),
    error: () => {},
  }
  const ctx = {
    logger: () => logger,
    provide: (_name: string, svc: PrGeniusService) => {
      service = svc
      return () => {}
    },
    effect: () => {},
    get: (name: string) => (name === 'slots' ? opts.slots : name === 'command' ? opts.command : undefined),
  }
  return { ctx, warns, service: () => service }
}

function runApply(host: ReturnType<typeof fakeHost>, callTool: (tool: string) => Promise<unknown>) {
  applyWith(host.ctx as never, parseConfig({}), {
    kb: resolveKbRoot(''),
    version: '0.0.0-test',
    invoker: { callTool, close: async () => {} },
  })
}

const okSlots = {
  inject: (_slot: string, factory: () => unknown) => {
    factory()
    return () => {}
  },
  register: () => () => {},
}

describe('command surface produces output (#102 c)', () => {
  it('the registered action returns the verdict text, not undefined (silence)', async () => {
    const actions: Array<() => unknown> = []
    const host = fakeHost({
      slots: okSlots,
      command: () => ({ action: (fn: () => unknown) => { actions.push(fn) } }),
    })
    runApply(host, async () => ({ verdict: 'READY_FOR_REVIEW' }))
    assert.equal(actions.length, 1, 'action must be attached')
    const out = await actions[0]()
    assert.equal(typeof out, 'string', 'cordis shows the action return value — undefined means silence')
    assert.ok((out as string).includes('READY_FOR_REVIEW'))
  })

  it('a failing analysis still returns text instead of throwing into silence', async () => {
    const actions: Array<() => unknown> = []
    const host = fakeHost({
      slots: okSlots,
      command: () => ({ action: (fn: () => unknown) => { actions.push(fn) } }),
    })
    runApply(host, async () => { throw new Error('engine unreachable') })
    const out = await actions[0]()
    assert.equal(typeof out, 'string')
    assert.ok((out as string).includes('coach_pr failed'))
    assert.ok((out as string).includes('engine unreachable'))
  })

  it('no action() attachment point is a failure, not a fake registration', () => {
    const host = fakeHost({ slots: okSlots, command: () => ({}) })
    runApply(host, async () => ({}))
    const report = host.service()!.describe().surfaces!
    assert.ok(!report.registered.some((e) => e.id === SURFACE_IDS.command))
    const failed = report.failed.find((e) => e.id === SURFACE_IDS.command)
    assert.ok(failed)
    assert.match(failed.reason ?? '', /action\(\)/)
  })

  it('a command service that throws is captured verbatim and does not crash apply()', () => {
    const host = fakeHost({
      slots: okSlots,
      command: () => { throw new Error(GUARD_TEXT) },
    })
    assert.doesNotThrow(() => runApply(host, async () => ({})))
    const report = host.service()!.describe().surfaces!
    const failed = report.failed.find((e) => e.id === SURFACE_IDS.command)
    assert.ok(failed)
    assert.equal(failed.refusals?.[0]?.error, GUARD_TEXT, 'exact guard text must be kept')
    assert.ok(host.service()!.hostReport().includes(GUARD_TEXT))
  })
})

describe('slot refusals keep the exact host text (#102 b)', () => {
  it('describe().surfaces and hostReport() both carry the verbatim refusal', () => {
    const host = fakeHost({
      slots: {
        inject: () => { throw new Error(GUARD_TEXT) },
        register: () => () => {},
      },
    })
    runApply(host, async () => ({}))
    const service = host.service()!
    const report = service.describe().surfaces!
    assert.equal(report.slotsAvailable, true)
    assert.ok(report.failed.length >= 4)
    for (const f of report.failed.filter((e) => e.id !== SURFACE_IDS.command)) {
      assert.ok(
        f.refusals?.some((r) => r.error === GUARD_TEXT),
        `${f.id}: exact refusal text missing from the structured report`,
      )
    }
    const text = service.hostReport({ dshVersion: '0.2.1-rc.3', sdkVersion: '0.2.1-rc.3', hostType: 'web' })
    assert.ok(text.includes(GUARD_TEXT))
    assert.ok(text.includes('DSH version: 0.2.1-rc.3'))
    assert.ok(text.includes('  [ ] sidebar footer action'))
  })

  it('hostReport() on a fully registering host checks all four boxes', () => {
    const host = fakeHost({
      slots: okSlots,
      command: () => ({ action: () => {} }),
    })
    runApply(host, async () => ({}))
    const text = host.service()!.hostReport({ installPath: 'cordis.patch.yml', hostType: 'web' })
    for (const label of ['sidebar footer action', 'conversation tab', 'right-pane panel', 'settings']) {
      assert.ok(text.includes(`  [x] ${label}`), `${label} should be checked`)
    }
    assert.ok(text.includes('install path used: cordis.patch.yml'))
    assert.ok(text.includes('guard errors (exact text, or "none"):\n  none'))
  })
})