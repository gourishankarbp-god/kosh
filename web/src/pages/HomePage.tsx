import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useApp, useDb, go } from '../app'
import type { LocalDb, Row } from '../db'
import { firstKeptMonth, istMonth } from '../db'
import {
  accounts, accountLabel, addMonths, balanceOf, budgetImpact, budgetStatus, byTopCategory, cashAccount, categories, categoryPath, compact, counted, csvEscape,
  downloadText, expenseLines, flows, fmtDay, fromIstDate, fyLabel, fyMonths, fyStart, greeting, inMonth, investmentHistory, istDate, METHODS, money,
  monthLabel, monthRange, upcomingBudgets, budgetStartChoices, monthTotals, moneySummary, nextDue, parseRupees, PLAN_KINDS, REVIEW_STATUSES, thisMonth, totals, txns, TYPES, FREQUENCIES,
  debitCards, debitCardLink, isDebitCard, resolveSpendAccount,
  type Account, type Category, type Txn,
} from '../logic'
import { loanList, createLoan, loanMove, closeLoan, reopenLoan, type Loan, type LoanKind, type LoanStep } from '../loans'
import { readStatement, type StmtRow } from '../statement'
import { importRows, readScreenshot } from '../importer'
import * as AI from '../ai'
import { toast } from '../toast'

import { Card, Stat, Page, Modal, Field, Bar, BudgetImpact, Empty, MonthSwitch, CategorySelect, AccountSelect, typeLabel, statusLabel, sign, TxnTable } from './ui'
import { TxnEditor } from './editor'
import { runway } from '../v2'
// ====================================================================== Home
export function Home() {
  const db = useDb(); const cats = categories(db)
  const [ym, setYm] = useState(thisMonth())
  const tot = monthTotals(db, ym); const ms = moneySummary(db)
  const top = byTopCategory(db, ym).slice(0, 8); const max = top[0]?.[1] ?? 1
  const review = txns(db).filter(t => REVIEW_STATUSES.includes(t.status)).length
  const recent = txns(db).filter(t => t.status !== 'REJECTED').sort((a, b) => b.dateMillis - a.dateMillis).slice(0, 8)
  const budgets = budgetStatus(db, thisMonth()).slice(0, 4)
  const openLoans = loanList(db).filter(l => !l.closed)
  const owedToMe = openLoans.filter(l => l.kind === 'LENT').reduce((a, l) => a + Math.max(0, l.pending), 0)
  const iOwe = openLoans.filter(l => l.kind === 'BORROWED').reduce((a, l) => a + Math.max(0, l.pending), 0)
  const name = localStorage.getItem('kosh.name')
  const [adding, setAdding] = useState(false)
  return <Page title={`${greeting()}${name ? ', ' + name : ''}`} actions={<button className="primary" onClick={() => setAdding(true)}>+ Add transaction</button>}>
    <MonthSwitch ym={ym} set={setYm} />
    <div className="stats">
      <Stat label="Income" value={money(tot.income, { paise: false })} tone="pos" /><Stat label="Spent" value={money(tot.expense, { paise: false })} tone="neg" />
      <Stat label="Invested & premiums" value={money(tot.invested, { paise: false })} /><Stat label="Left over" value={money(tot.income + tot.refunds - tot.expense - tot.invested, { paise: false })} />
    </div>
    {tot.archived && <p className="muted">This month is archived in Drive: totals only. Open it under Archive for the transactions.</p>}
    <div className="cols">
      <Card title="Where the money went">{top.length ? top.map(([c, v]) => <div key={c} className="catrow"><span>{cats.get(c)?.name ?? c}</span><Bar pct={v * 100 / max} /><b>{compact(v)}</b></div>) : <Empty>No spending recorded.</Empty>}</Card>
      <div>
        <Card title="Money">
          <div className="kv"><span>In bank accounts</span><b>{money(ms.bank, { paise: false })}</b></div>
          <div className="kv"><span>Cash in hand</span><b>{money(ms.cash, { paise: false })}</b></div>
          <div className="kv"><span>Credit cards owed</span><b>{money(ms.cards, { paise: false })}</b></div>
          <a href="#/accounts" className="small">Accounts →</a>
        </Card>
        <Card title="Runway">{(() => { const r = runway(db); return <>
          {r.points.map(p => <div key={p.days} className="kv"><span>In {p.days === 365 ? 'a year' : p.days + ' days'}</span><b className={p.balance < 0 ? 'neg' : ''}>{money(p.balance, { paise: false })}</b></div>)}
          <small className="muted">From {money(r.start, { paise: false })} today (cards' dues taken off), your recurring bills and income, and day-to-day spending of about {money(r.dailySpend, { paise: false })} a day (last 90 days).{r.zeroInDays != null ? ` At this rate money runs short in ${r.zeroInDays} days.` : ''}</small></> })()}
        </Card>
        {openLoans.length > 0 && <Card title="Lent & borrowed" actions={<a href="#/loans">Loans →</a>}>
          {owedToMe > 0 && <div className="kv"><span>Owed to you ({openLoans.filter(l => l.kind === 'LENT' && l.pending > 0).length})</span><b>{money(owedToMe, { paise: false })}</b></div>}
          {iOwe > 0 && <div className="kv"><span>You owe ({openLoans.filter(l => l.kind === 'BORROWED' && l.pending > 0).length})</span><b>{money(iOwe, { paise: false })}</b></div>}
        </Card>}
        {review > 0 && <Card title="Waiting for you"><p>{review} transaction(s) to check. <a href="#/review">Review →</a></p></Card>}
        {budgets.length > 0 && <Card title="Budgets this month">{budgets.map(b => <a key={b.uid} href="#/budgets" className="catrow plain" title={`${money(b.available - b.spent, { paise: false })} left`}><span>{b.name}</span><Bar pct={b.pct} warn={b.pct >= 100} /><b>{b.pct}%</b></a>)}</Card>}
      </div>
    </div>
    <Card title="Recent" actions={<a href="#/txns">All transactions →</a>}><TxnTable list={recent} /></Card>
    {adding && <TxnEditor onClose={() => setAdding(false)} />}
  </Page>
}

