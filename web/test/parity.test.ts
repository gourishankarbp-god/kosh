// Phone/web parity: computes every 2.0 metric from parity/dataset.json and compares with parity/expected.json.
// The Android twin is app/src/test/java/com/prash/kosh/engine/AnalyticsParityTest.kt.
// To regenerate expected.json after a deliberate rule change:  KOSH_WRITE_EXPECTED=1 npx vitest run test/parity.test.ts
// (then re-check the hand-verified numbers below and run the Android test).
import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as A from '../src/analytics'
import * as G from '../src/agents'

const root = resolve(__dirname, '../../parity')
const ds = JSON.parse(readFileSync(resolve(root, 'dataset.json'), 'utf8'))
const IST = 330 * 60_000
const txns: A.ATxn[] = ds.transactions.map((t: any) => ({ ...t, dateMillis: Date.parse(t.at + ':00Z') - IST }))
const cats: A.ACategory[] = ds.categories
const subs: A.ATxn[] = ds.subscriptionTransactions.map((t: any) => ({ ...t, dateMillis: Date.parse(t.at + ':00Z') - IST }))

function agentInput(): G.AgentInput {
  return {
    txns: [...txns, ...subs], cats, range: ds.range, today: ds.today, archives: ds.archives, budgets: ds.budgets, cards: ds.cards, rules: ds.rules,
    avgMonthlyIncome: ds.avgMonthlyIncome, unknownMessages: ds.agentContext.unknownMessages, daysSinceSync: ds.agentContext.daysSinceSync, daysSinceBackup: ds.agentContext.daysSinceBackup,
    goals: ds.goals.map((g: any) => ({ name: g.name, targetPaise: g.targetPaise, targetDate: g.targetDate, contributions: g.contributions.map((c: any) => ({ amountPaise: c.amountPaise, dateMillis: Date.parse(c.at + ':00Z') - IST })) })),
  }
}

const goalContribs = (g: any) => g.contributions.map((c: any) => ({ amountPaise: c.amountPaise, dateMillis: Date.parse(c.at + ':00Z') - IST }))
const monthRange = (m: string): A.DateRange => {
  const [y, mo] = m.split('-').map(Number)
  return { start: `${m}-01`, end: `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}` }
}

export function compute() {
  const r: A.DateRange = ds.range; const today: string = ds.today
  return {
    summary: A.summary(txns, r),
    summaryPrevious: A.summary(txns, A.comparablePrevious({ start: r.start, end: today })),
    summaryWithArchive: A.summary(txns, ds.archiveRange, ds.archives),
    behaviour: A.behaviour(txns, cats, r, today),
    behaviourNightWindow: A.behaviour(txns, cats, r, today, { smallTicketPaise: 50_000, nightStartHour: 21, nightEndHour: 23 }),
    byTopCategory: A.byTopCategory(txns, cats, r),
    daily: A.dailySpend(txns, r, today),
    budget: A.budgetSummary(ds.budgets, r, today),
    budgetMonthOver: A.budgetSummary(ds.budgets, r, '2026-12-03'),
    budgetBeforeStart: A.budgetSummary(ds.budgets, r, '2026-10-31'),
    liquidity: A.liquidity(ds.accounts),
    comparable: ds.comparableCases.map((c: A.DateRange) => A.comparablePrevious(c)),
    fy: [A.fyRange('2026-03-31'), A.fyRange('2026-04-01'), A.fyRange(today)],
    elapsed: [A.elapsedDays(r, today), A.elapsedDays(r, '2026-10-01'), A.elapsedDays(r, '2027-01-01')],
    remaining: [A.remainingDays(r, today), A.remainingDays(r, '2026-10-01'), A.remainingDays(r, '2027-01-01')],
    findings: A.findings(txns, cats, r, today),
    rounding: ds.roundingCases.map(([a, b]: number[]) => A.divRound(a, b)),
    percent: ds.percentCases.map(([a, b]: number[]) => A.percent(a, b)),
    change: ds.changeCases.map(([a, b]: number[]) => A.changePercent(a, b)),
    // ---- 1.3.0
    cards: ds.cards.map((c: A.ACard) => A.cardReport(c, txns, cats, r, today)),
    cardsUtilisation: A.cardsUtilisation(ds.cards.map((c: A.ACard) => A.cardReport(c, txns, cats, r, today))),
    recurring: A.recurringReport(ds.rules, txns, ds.avgMonthlyIncome),
    candidates: A.recurringCandidates([...txns, ...subs], today, new Set(ds.knownMerchants)),
    cashFlow: A.cashFlowByMonth(txns, ds.flowMonths, ds.archives),
    cashMoves: A.cashMoves(txns, ds.cashAccountId, r),
    forecast: A.forecast(A.liquidity(ds.accounts).available, today, ds.schedules, ds.cardDues, txns, cats),
    goals: ds.goals.map((g: any) => A.goalReport(g.targetPaise, g.contributions.map((c: any) => ({ amountPaise: c.amountPaise, dateMillis: Date.parse(c.at + ':00Z') - IST })), g.targetDate, today)),
    classes: A.spendClasses(txns, cats, new Map(Object.entries(ds.classes)), r),
    quality: A.dataQuality(txns),
    health: ds.healthCases.map((h: any) => A.healthScore(h)),
    occurrences: ds.occurrenceCases.map(([a, f, from]: string[]) => A.nextOccurrence(a, f, from)),
    // ---- 1.4.0
    agents: G.runAgents(agentInput()),
    reports: ds.reportKinds.map((k: G.ReportKind) => G.buildReport([...txns, ...subs], cats, G.reportRange(k, today), today, ds.archives, ds.rules, ds.avgMonthlyIncome)),
    findingsKey: G.findingsKey(r, G.runAgents(agentInput())),
    // ---- 1.5.0
    goalSimulations: ds.goalSimulations.map(([i, m]: number[]) => { const g = ds.goals[i]
      return A.goalSimulation(g.targetPaise, goalContribs(g), g.targetDate, today, m) }),
    simulatorScales: ds.goals.map((g: any) => A.goalSimulatorScale(A.goalReport(g.targetPaise, goalContribs(g), g.targetDate, today))),
    heatmaps: ds.heatmapMonths.map((m: string) => A.spendHeatmap(txns, monthRange(m), today)),
    heatmapDays: ds.heatmapDays.map((d: string) => A.dayExpenses(txns, d).map(t => t.id)),
  }
}

describe('parity fixture', () => {
  const out = JSON.parse(JSON.stringify(compute()))
  if (process.env.KOSH_WRITE_EXPECTED) writeFileSync(resolve(root, 'expected.json'), JSON.stringify(out, null, 2) + '\n')

  it('matches parity/expected.json (shared with the Android test)', () => {
    const expected = JSON.parse(readFileSync(resolve(root, 'expected.json'), 'utf8'))
    expect(out).toEqual(expected)
  })

  // Figures worked out by hand from the fixture, so expected.json is not just "whatever the code said".
  it('period summary follows the spec rules', () => {
    const s = out.summary
    expect(s.income).toBe(8_500_000)
    // Rent 25,000 + Swiggy 450 + 620 + Blinkit 150 + Amazon 3,000 + tea 30 + Jio 799 + Uber 180 + DMart 2,400 = ₹32,629.
    // Review, Check and rejected items, transfers (ATM, card bill) and the Dec 1 00:00 entry are excluded.
    expect(s.grossExpense).toBe(3_262_900)
    expect(s.refunds).toBe(50_000)
    expect(s.netExpense).toBe(3_212_900)
    expect(s.invested).toBe(350_000)
    expect(s.transfers).toBe(1_700_000)
    expect(s.netSavings).toBe(5_287_100)
    expect(s.savingsRate).toBe(62) // 52,871 ÷ 85,000 = 62.2%
    expect(out.summaryWithArchive.archivedMonths).toBe(1) // August is inside Aug–Nov; July is not
    expect(out.summaryWithArchive.income).toBe(8_500_000 * 2 + 8_000_000)
  })

  it('behaviour metrics', () => {
    const b = out.behaviour
    expect(b.days).toBe(20)
    expect(b.dailyAverage).toBe(160_645) // 3,212,900 ÷ 20 = 160,645
    expect(b.count).toBe(9)
    expect(b.smallTicket).toEqual({ total: 36_000, count: 3 }) // Blinkit 150, tea 30, Uber 180 (< ₹200)
    expect(b.largest).toEqual({ amountPaise: 2_500_000, merchant: 'Landlord', id: 'n02' })
    expect(b.medianValue).toBe(62_000) // 9 values; the 5th smallest is Swiggy 620
    expect(b.night).toEqual({ total: 80_000, count: 2 }) // 23:15 Swiggy + 02:30 Uber
    expect(b.fixed).toBe(2_579_900) // rent (parent housing is fixed) + Jio (bills.mobile is fixed)
    expect(b.fixed + b.variable).toBe(3_262_900)
    expect(b.refundRatio).toBe(2) // 500 ÷ 32,629 = 1.5% → 2
  })

  it('liquidity leaves out loans, debit cards and archived accounts; card owed is separate', () => {
    expect(out.liquidity).toEqual({ bank: 6_200_000, cash: 300_000, wallet: 50_000, available: 6_550_000, cardOutstanding: 1_850_000 })
  })

  it('budget position', () => {
    const g = out.budget
    expect(g.available).toBe(850_000); expect(g.spent).toBe(762_900); expect(g.remaining).toBe(87_100)
    expect(g.daysLeft).toBe(11) // 20–30 Nov, today included
    expect(g.safeDaily).toBe(7_918) // 87,100 ÷ 11, rounded down
    expect(g.projected).toBe(1_144_350) // 762,900 × 30 ÷ 20
    expect(g.overrunLikely).toBe(true)
    expect(g.approaching).toEqual(['bills']); expect(g.over).toEqual(['food']); expect(g.adherence).toBe(75)
    expect(out.budgetMonthOver.safeDaily).toBeNull(); expect(out.budgetMonthOver.projected).toBe(762_900)
    expect(out.budgetBeforeStart.projected).toBeNull()
  })

  it('comparison windows have equal length', () => {
    expect(out.comparable).toEqual([
      { start: '2026-10-01', end: '2026-10-20' }, { start: '2026-10-01', end: '2026-10-31' }, { start: '2026-06-01', end: '2026-08-31' },
      { start: '2026-02-01', end: '2026-02-28' }, { start: '2026-02-01', end: '2026-02-28' }, { start: '2026-11-03', end: '2026-11-09' },
      { start: '2025-12-01', end: '2025-12-31' }, { start: '2025-04-01', end: '2026-03-31' }, { start: '2024-12-01', end: '2025-11-30' },
    ])
  })

  it('findings are evidence-backed', () => {
    expect(out.findings).toEqual([
      { kind: 'CATEGORY_UP', categoryId: 'food', cur: 465_000, prev: 140_000, pct: 232 },
      { kind: 'SAVINGS_RATE', cur: 62, prev: 68 },
    ])
  })

  it('rounding is half away from zero', () => {
    expect(out.rounding).toEqual([3, -3, 2, -2, 0, 1, 0, 123457])
    expect(out.percent).toEqual([33, 67, null, null, 80, 100])
    expect(out.change).toEqual([50, -50, -88, -113, null, -100])
  })

  it('1.4.0: Gemini may only reword the given figures (same rules as the phone)', async () => {
    const { validateNarrative } = await import('../src/ai')
    const facts = '- Food spending is up 232%. ₹1,400 → ₹4,650, compared with the same days of the previous period.\n- Safe to spend ₹79 a day'
    expect(validateNarrative('## Briefing\n* **Food** up 232% (₹1,400 → ₹4,650)\n* Keep to ₹79 a day', facts)).toBe('Briefing\n• Food up 232% (₹1,400 → ₹4,650)\n• Keep to ₹79 a day')
    expect(validateNarrative('Food up 232%, about ₹5,000 more', facts)).toBeNull()
    expect(validateNarrative('Food up 250%', facts)).toBeNull()
    expect(validateNarrative('This looks like fraud at ₹4,650', facts)).toBeNull()
  })

  it('1.4.0: agents and reports', () => {
    const a = out.agents as G.AgentFinding[]
    const kinds = a.map(f => `${f.agent}:${f.kind}${f.ref ? ':' + f.ref : ''}`)
    // Ranked: act-now items first (budget overrun and food over budget), then worth-a-look, then information.
    expect(a.slice(0, 2).map(f => f.kind)).toEqual(['OVERRUN_LIKELY', 'OVER'])
    expect(a.every((f, i) => i === 0 || a[i - 1].severity >= f.severity)).toBe(true)
    expect(a.find(f => f.kind === 'UNUSUAL_AMOUNT')).toEqual({ agent: 'ANOMALY', kind: 'UNUSUAL_AMOUNT', severity: 2, impact: 120_000, ref: 'z4', values: [150_000, 30_000, 90] })
    expect(a.find(f => f.kind === 'NEW_MERCHANT_LARGE')?.ref).toBe('c1')
    expect(a.filter(f => f.agent === 'ANOMALY')).toHaveLength(2) // nothing else in November is unusual
    expect(kinds).toContain('CARDS:DUE_SOON:hsbc')
    expect(kinds).toContain('CARDS:NO_LIMIT:rbl')
    expect(kinds).toContain('SUBSCRIPTIONS:AMOUNT_CHANGED:r-jio')
    expect(kinds).toContain('SUBSCRIPTIONS:POSSIBLE_DUPLICATE:Netflix')
    expect(kinds).toContain('SAVINGS:GOAL_BEHIND:Europe trip')
    expect(kinds).toContain('BUDGET:APPROACHING:bills')
    expect(kinds).toContain('QUALITY:NO_BACKUP')
    expect(kinds).toContain('QUALITY:SYNC_STALE')
    expect(a.find(f => f.kind === 'REVIEW_WAITING')?.values).toEqual([2, 111_900]) // the Review and Check items in the fixture
    const [week, lastWeek, month, lastMonth] = out.reports
    expect(week.range).toEqual({ start: '2026-11-16', end: '2026-11-22' }) // 20 Nov 2026 is a Friday
    expect(lastWeek.range).toEqual({ start: '2026-11-09', end: '2026-11-15' })
    expect(month.complete).toBe(false); expect(month.daysCovered).toBe(20)
    expect(lastMonth.complete).toBe(true); expect(lastMonth.range).toEqual({ start: '2026-10-01', end: '2026-10-31' })
    expect(month.coverage).toEqual({ archivedMonths: 0, pendingCount: 2, pendingAmount: 111_900, uncategorised: 0 })
    expect(out.reports[5].range).toEqual({ start: '2025-04-01', end: '2026-03-31' })
  })

  it('1.3.0: cards, recurring, cash flow, goals, classes, quality, health', () => {
    expect(out.cards[0]).toMatchObject({ outstanding: 1_850_000, limit: 10_000_000, available: 8_150_000, utilisation: 19, spend: 362_000, payments: 1_200_000, refunds: 50_000, totalDue: 1_700_000, minDue: 85_000, daysToDue: 5, dueSoon: true })
    expect(out.cards[1]).toMatchObject({ limit: null, available: null, utilisation: null, totalDue: null, daysToDue: null, dueSoon: false })
    expect(out.cardsUtilisation).toMatchObject({ utilisation: 19, withLimit: 1, withoutLimit: 1 })
    // Jio 699 + rent 25,000 + LIC 10,500 ÷ 3 = ₹29,199 a month; salary and paused/one-time rules are not expenses.
    expect(out.recurring).toEqual({ activeCount: 4, monthlyExpense: 2_919_900, annualExpense: 35_038_800, monthlyIncome: 8_500_000, burden: 34,
      changes: [{ ruleId: 'r-jio', expected: 69_900, last: 79_900, pct: 14 }] })
    expect(out.candidates).toEqual([{ merchant: 'Netflix', typical: 64_900, months: 4, lastDate: '2026-11-16', possibleDuplicate: true }])
    expect(out.cashFlow.map((m: any) => m.net)).toEqual([8_000_000 - 3_000_000 - 350_000, 0, 5_605_100, 4_937_100])
    expect(out.cashMoves).toEqual({ withdrawn: 500_000, deposited: 0, spent: 3_000 })
    const f = out.forecast
    // RD 5,000 + card due 17,000 + rent 25,000 + Jio 699 + LIC 10,500 + overdue bill 100 today and again on 15 Dec.
    expect(f.knownOut).toBe(5_839_900)
    expect(f.expectedIn).toBe(8_500_000)
    expect(f.dailyVariable).toBe(11_089) // ₹9,980 of non-recurring, non-fixed spending in the last 90 days ÷ 90
    expect(f.endWithoutIncome).toBe(6_550_000 - 5_839_900 - 11_089 * 30)
    expect(out.goals[0]).toEqual({ saved: 3_500_000, remaining: 6_500_000, pct: 35, requiredMonthly: 928_571, monthlyPace: 500_000, projectedDate: '2027-12-20', onTrack: false })
    expect(out.goals[1]).toMatchObject({ remaining: 0, pct: 100, requiredMonthly: null, projectedDate: '2026-11-20', onTrack: null })
    expect(out.classes).toEqual({ essential: 2_937_900, discretionary: 307_000, unclassified: 18_000 })
    expect(out.quality).toMatchObject({ pending: 1, review: 1, duplicates: 0, unmatchedRefunds: 0 })
    expect(out.health[0].score).toBe(70); expect(out.health[1].score).toBeNull()
    expect(out.health[0].components.map((c: any) => c.score)).toEqual([100, 75, 22, 89, 65, 53])
    expect(out.occurrences).toEqual(['2026-02-28', '2026-07-31', '2027-03-09', '2026-12-15', null, '2025-02-28'])
  })

  it('1.5.0: goal simulator and spending heatmap', () => {
    // Europe trip: ₹65,000 left, target June 2027, today 20 Nov 2026.
    expect(out.goalSimulations).toEqual([
      { monthlyPaise: 500_000, remaining: 6_500_000, months: 13, projectedDate: '2027-12-20', onTrack: false, monthsVsTarget: 6 }, // 65,000 ÷ 5,000 = 13
      { monthlyPaise: 1_100_000, remaining: 6_500_000, months: 6, projectedDate: '2027-05-20', onTrack: true, monthsVsTarget: -1 }, // 5.9 → 6 months
      { monthlyPaise: 0, remaining: 6_500_000, months: null, projectedDate: null, onTrack: null, monthsVsTarget: null },
      { monthlyPaise: 100_000, remaining: 0, months: 0, projectedDate: '2026-11-20', onTrack: null, monthsVsTarget: null }, // Laptop already reached
      { monthlyPaise: 6_500_000, remaining: 6_500_000, months: 1, projectedDate: '2026-12-20', onTrack: true, monthsVsTarget: -6 },
    ])
    // max(2 × 9,285.71, 2 × 5,000, 65,000 ÷ 6) = ₹18,571.42 → ₹19,000; starts at the recent pace ₹5,000.
    expect(out.simulatorScales).toEqual([{ max: 1_900_000, step: 50_000, start: 500_000 }, { max: 0, step: 50_000, start: 0 }])
    const [nov, oct, dec] = out.heatmaps
    expect(nov.leadingBlanks).toBe(6) // 1 Nov 2026 is a Sunday
    expect(nov.days).toHaveLength(30)
    expect(nov.total).toBe(3_262_900) // same as the period's gross expense
    expect(nov.spendDays).toBe(9); expect(nov.max).toBe(2_500_000)
    const lv = Object.fromEntries(nov.days.filter((d: A.HeatDay) => d.level > 0).map((d: A.HeatDay) => [d.date.slice(8), d.level]))
    // Ranked among 9 spending days: 3,000 / 15,000 / 18,000 → 1; 45,000 / 62,000 → 2; 79,900 / 2,40,000 → 3; 3,00,000 / 25,00,000 → 4.
    expect(lv).toEqual({ '11': 1, '10': 1, '19': 1, '07': 2, '08': 2, '03': 3, '14': 3, '12': 4, '02': 4 })
    expect(nov.days.filter((d: A.HeatDay) => d.future)).toHaveLength(10) // 21–30 Nov
    expect(nov.days[12]).toEqual({ date: '2026-11-13', amountPaise: 0, count: 0, level: 0, future: false }) // only Review/rejected items that day
    expect(oct.leadingBlanks).toBe(3); expect(oct.total).toBe(2_894_900); expect(oct.spendDays).toBe(7)
    expect(oct.days[30]).toMatchObject({ date: '2026-10-31', amountPaise: 25_000 }) // 23:59 IST stays in October
    expect(dec.leadingBlanks).toBe(1); expect(dec.days[0]).toMatchObject({ amountPaise: 12_345, level: 1, future: true }) // 00:00 IST is 1 Dec
    expect(out.heatmapDays).toEqual([['n02'], ['n04'], [], []])
  })
})
