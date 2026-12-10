package com.prash.kosh.engine

import com.prash.kosh.engine.Analytics.DateRange
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.time.LocalDate
import java.time.LocalDateTime

/**
 * Phone/web parity: computes every 2.0 metric from parity/dataset.json and requires exactly parity/expected.json,
 * the same file web/test/parity.test.ts checks. A difference means the two apps would show different numbers.
 */
class AnalyticsParityTest {
    private val root = listOf(File("../parity"), File("parity")).first { it.isDirectory }
    private val ds = Json.parseToJsonElement(File(root, "dataset.json").readText()).jsonObject

    private fun str(e: JsonElement?) = (e as? JsonPrimitive)?.contentOrNull
    private fun range(o: JsonElement) = DateRange(LocalDate.parse(str(o.jsonObject["start"])), LocalDate.parse(str(o.jsonObject["end"])))

    private fun millis(at: String?) = LocalDateTime.parse(at).atZone(Analytics.IST).toInstant().toEpochMilli()
    private fun txn(e: JsonElement): Analytics.Txn {
        val o = e.jsonObject
        return Analytics.Txn(
            str(o["id"])!!, str(o["type"])!!, str(o["status"])!!, str(o["direction"])!!, o["amountPaise"]!!.jsonPrimitive.long,
            millis(str(o["at"])), str(o["categoryId"]), str(o["merchant"]), str(o["accountId"]), str(o["toAccountId"]),
            o["splits"]!!.jsonArray.map { s -> Analytics.Split(str(s.jsonObject["categoryId"])!!, s.jsonObject["amountPaise"]!!.jsonPrimitive.long) },
            recurringId = str(o["recurringId"]), sources = str(o["sources"]), confidence = (o["confidence"] as? JsonPrimitive)?.contentOrNull?.toInt(),
            linkedTxnId = str(o["linkedTxnId"]),
        )
    }
    private val txns = ds["transactions"]!!.jsonArray.map(::txn)
    private val subs = ds["subscriptionTransactions"]!!.jsonArray.map(::txn)
    private fun lng(e: JsonElement?) = (e as? JsonPrimitive)?.contentOrNull?.toLong()
    private fun date(e: JsonElement?) = str(e)?.let { LocalDate.parse(it) }
    private val cats = ds["categories"]!!.jsonArray.map { e -> val o = e.jsonObject; Analytics.Category(str(o["id"])!!, str(o["parentId"]), o["isFixed"]!!.jsonPrimitive.boolean) }
    private val accounts = ds["accounts"]!!.jsonArray.map { e -> val o = e.jsonObject
        Analytics.Account(str(o["id"])!!, str(o["kind"])!!, str(o["bank"]), o["archived"]!!.jsonPrimitive.boolean, o["balancePaise"]!!.jsonPrimitive.long) }
    private val budgets = ds["budgets"]!!.jsonArray.map { e -> val o = e.jsonObject
        Analytics.Budget(str(o["categoryId"])!!, o["availablePaise"]!!.jsonPrimitive.long, o["spentPaise"]!!.jsonPrimitive.long) }
    private val archives = ds["archives"]!!.jsonArray.map { e -> val o = e.jsonObject
        Analytics.Archive(str(o["month"])!!, o["income"]!!.jsonPrimitive.long, o["expense"]!!.jsonPrimitive.long, o["refunds"]!!.jsonPrimitive.long, o["invested"]!!.jsonPrimitive.long) }

    // ---------------------------------------------------------------- JSON in the web test's shape
    private fun n(v: Number?): JsonElement = if (v == null) JsonNull else JsonPrimitive(v)
    private fun s(v: String?): JsonElement = if (v == null) JsonNull else JsonPrimitive(v)
    private fun pairs(l: List<Pair<Any, Long>>) = buildJsonArray { l.forEach { (k, v) -> add(buildJsonArray { add(JsonPrimitive(k.toString())); add(JsonPrimitive(v)) }) } }
    private fun strings(l: List<String>) = buildJsonArray { l.forEach { add(JsonPrimitive(it)) } }
    private fun nums(l: List<Number?>) = buildJsonArray { l.forEach { add(n(it)) } }
    private fun json(r: DateRange) = buildJsonObject { put("start", r.start.toString()); put("end", r.end.toString()) }
    private fun json(b: Analytics.Bucket) = buildJsonObject { put("total", b.total); put("count", b.count) }
    private fun json(x: Analytics.Summary) = buildJsonObject {
        put("income", x.income); put("grossExpense", x.grossExpense); put("refunds", x.refunds); put("netExpense", x.netExpense)
        put("invested", x.invested); put("transfers", x.transfers); put("netSavings", x.netSavings); put("savingsRate", n(x.savingsRate))
        put("count", x.count); put("archivedMonths", x.archivedMonths)
    }
    private fun json(b: Analytics.Behaviour) = buildJsonObject {
        put("days", b.days); put("dailyAverage", b.dailyAverage); put("weeklyAverage", b.weeklyAverage)
        put("weekday", json(b.weekday)); put("weekend", json(b.weekend)); put("night", json(b.night))
        put("bands", buildJsonObject { put("morning", b.bands.morning); put("afternoon", b.bands.afternoon); put("evening", b.bands.evening); put("night", b.bands.night) })
        put("smallTicket", json(b.smallTicket)); put("count", b.count); put("averageValue", n(b.averageValue)); put("medianValue", n(b.medianValue))
        put("largest", b.largest?.let { l -> buildJsonObject { put("amountPaise", l.amountPaise); put("merchant", s(l.merchant)); put("id", l.id) } } ?: JsonNull)
        put("topMerchants", pairs(b.topMerchants)); put("merchantConcentration", n(b.merchantConcentration))
        put("topCategories", pairs(b.topCategories)); put("categoryConcentration", n(b.categoryConcentration))
        put("refundRatio", n(b.refundRatio)); put("volatility", n(b.volatility)); put("fixed", b.fixed); put("variable", b.variable)
    }
    private fun json(g: Analytics.BudgetSummary) = buildJsonObject {
        put("available", g.available); put("spent", g.spent); put("remaining", g.remaining); put("utilisation", n(g.utilisation))
        put("daysLeft", g.daysLeft); put("safeDaily", n(g.safeDaily)); put("projected", n(g.projected)); put("overrunLikely", g.overrunLikely)
        put("approaching", strings(g.approaching)); put("over", strings(g.over)); put("adherence", n(g.adherence))
    }
    private fun json(l: Analytics.Liquidity) = buildJsonObject {
        put("bank", l.bank); put("cash", l.cash); put("wallet", l.wallet); put("available", l.available); put("cardOutstanding", l.cardOutstanding)
    }
    private fun json(f: Analytics.Finding) = when (f) {
        is Analytics.Finding.CategoryUp -> buildJsonObject { put("kind", "CATEGORY_UP"); put("categoryId", f.categoryId); put("cur", f.cur); put("prev", f.prev); put("pct", f.pct) }
        is Analytics.Finding.SavingsRate -> buildJsonObject { put("kind", "SAVINGS_RATE"); put("cur", f.cur); put("prev", f.prev) }
        is Analytics.Finding.SmallTicketUp -> buildJsonObject { put("kind", "SMALL_TICKET_UP"); put("cur", f.cur); put("prev", f.prev); put("pct", f.pct) }
    }
    private fun dj(x: LocalDate?): JsonElement = s(x?.toString())
    private fun json(c: Analytics.CardReport) = buildJsonObject {
        put("accountId", c.accountId); put("outstanding", c.outstanding); put("limit", n(c.limit)); put("available", n(c.available)); put("utilisation", n(c.utilisation))
        put("spend", c.spend); put("payments", c.payments); put("refunds", c.refunds); put("fees", c.fees); put("interest", c.interest)
        put("statementBalance", n(c.statementBalance)); put("totalDue", n(c.totalDue)); put("minDue", n(c.minDue)); put("dueDate", dj(c.dueDate))
        put("daysToDue", n(c.daysToDue)); put("dueSoon", c.dueSoon); put("topCategories", pairs(c.topCategories))
    }
    private fun json(e: Analytics.ForecastEvent) = buildJsonObject { put("date", e.date.toString()); put("label", e.label); put("amountPaise", e.amountPaise); put("income", e.income) }
    private fun json(h: Analytics.Health) = buildJsonObject {
        put("score", n(h.score)); put("coveredWeight", h.coveredWeight)
        put("components", JsonArray(h.components.map { c -> buildJsonObject { put("key", c.key); put("weight", c.weight); put("score", n(c.score)); put("detail", c.detail) } }))
    }
    private fun cases(key: String) = ds[key]!!.jsonArray.map { it.jsonArray.let { a -> a[0].jsonPrimitive.long to a[1].jsonPrimitive.long } }

    private fun compute(): JsonObject {
        val r = range(ds["range"]!!); val today = LocalDate.parse(str(ds["today"]))
        val d = { s: String -> LocalDate.parse(s) }
        return buildJsonObject {
            put("summary", json(Analytics.summary(txns, r)))
            put("summaryPrevious", json(Analytics.summary(txns, Analytics.comparablePrevious(DateRange(r.start, today)))))
            put("summaryWithArchive", json(Analytics.summary(txns, range(ds["archiveRange"]!!), archives)))
            put("behaviour", json(Analytics.behaviour(txns, cats, r, today)))
            put("behaviourNightWindow", json(Analytics.behaviour(txns, cats, r, today, smallTicketPaise = 50_000, nightStartHour = 21, nightEndHour = 23)))
            put("byTopCategory", pairs(Analytics.byTopCategory(txns, cats, r)))
            put("daily", pairs(Analytics.dailySpend(txns, r, today)))
            put("budget", json(Analytics.budgetSummary(budgets, r, today)))
            put("budgetMonthOver", json(Analytics.budgetSummary(budgets, r, d("2026-12-03"))))
            put("budgetBeforeStart", json(Analytics.budgetSummary(budgets, r, d("2026-10-31"))))
            put("liquidity", json(Analytics.liquidity(accounts)))
            put("comparable", JsonArray(ds["comparableCases"]!!.jsonArray.map { json(Analytics.comparablePrevious(range(it))) }))
            put("fy", JsonArray(listOf(d("2026-03-31"), d("2026-04-01"), today).map { json(Analytics.fyRange(it)) }))
            put("elapsed", nums(listOf(Analytics.elapsedDays(r, today), Analytics.elapsedDays(r, d("2026-10-01")), Analytics.elapsedDays(r, d("2027-01-01")))))
            put("remaining", nums(listOf(Analytics.remainingDays(r, today), Analytics.remainingDays(r, d("2026-10-01")), Analytics.remainingDays(r, d("2027-01-01")))))
            put("findings", JsonArray(Analytics.findings(txns, cats, r, today).map { json(it) }))
            put("rounding", nums(cases("roundingCases").map { (a, b) -> Analytics.divRound(a, b) }))
            put("percent", nums(cases("percentCases").map { (a, b) -> Analytics.percent(a, b) }))
            put("change", nums(cases("changeCases").map { (a, b) -> Analytics.changePercent(a, b) }))
            // ---- 1.3.0
            val cards = ds["cards"]!!.jsonArray.map { e -> val o = e.jsonObject
                Analytics.Card(str(o["accountId"])!!, lng(o["balancePaise"])!!, lng(o["limitPaise"]), lng(o["statementBalancePaise"]), lng(o["totalDuePaise"]), lng(o["minDuePaise"]), date(o["dueDate"])) }
            val reports = cards.map { Analytics.cardReport(it, txns, cats, r, today) }
            put("cards", JsonArray(reports.map { json(it) }))
            put("cardsUtilisation", Analytics.cardsUtilisation(reports).let { u -> buildJsonObject {
                put("utilisation", n(u.utilisation)); put("withLimit", u.withLimit); put("withoutLimit", u.withoutLimit); put("outstanding", u.outstanding); put("limit", u.limit) } })
            val rules = ds["rules"]!!.jsonArray.map { e -> val o = e.jsonObject
                Analytics.Rule(str(o["id"])!!, str(o["name"])!!, str(o["type"])!!, lng(o["amountPaise"])!!, str(o["frequency"])!!, o["active"]!!.jsonPrimitive.boolean,
                    date(o["nextDueDate"]), date(o["startDate"])!!, str(o["merchant"])) }
            put("recurring", Analytics.recurringReport(rules, txns, lng(ds["avgMonthlyIncome"])!!).let { x -> buildJsonObject {
                put("activeCount", x.activeCount); put("monthlyExpense", x.monthlyExpense); put("annualExpense", x.annualExpense); put("monthlyIncome", x.monthlyIncome); put("burden", n(x.burden))
                put("changes", JsonArray(x.changes.map { c -> buildJsonObject { put("ruleId", c.ruleId); put("expected", c.expected); put("last", c.last); put("pct", c.pct) } }))
            } })
            val known = ds["knownMerchants"]!!.jsonArray.map { str(it)!! }.toSet()
            put("candidates", JsonArray(Analytics.recurringCandidates(txns + subs, today, known).map { c -> buildJsonObject {
                put("merchant", c.merchant); put("typical", c.typical); put("months", c.months); put("lastDate", c.lastDate.toString()); put("possibleDuplicate", c.possibleDuplicate) } }))
            val months = ds["flowMonths"]!!.jsonArray.map { java.time.YearMonth.parse(str(it)) }
            put("cashFlow", JsonArray(Analytics.cashFlowByMonth(txns, months, archives).map { m -> buildJsonObject {
                put("month", m.month); put("income", m.income); put("refunds", m.refunds); put("expense", m.expense); put("invested", m.invested); put("net", m.net); put("archived", m.archived) } }))
            put("cashMoves", Analytics.cashMoves(txns, str(ds["cashAccountId"]), r).let { c -> buildJsonObject { put("withdrawn", c.withdrawn); put("deposited", c.deposited); put("spent", c.spent) } })
            val schedules = ds["schedules"]!!.jsonArray.map { e -> val o = e.jsonObject
                Analytics.Schedule(str(o["label"])!!, lng(o["amountPaise"])!!, o["income"]!!.jsonPrimitive.boolean, str(o["frequency"])!!, date(o["anchor"])!!, date(o["next"])) }
            val dues = ds["cardDues"]!!.jsonArray.map { e -> val o = e.jsonObject
                Analytics.ForecastEvent(date(o["date"])!!, str(o["label"])!!, lng(o["amountPaise"])!!, o["income"]!!.jsonPrimitive.boolean) }
            put("forecast", Analytics.forecast(Analytics.liquidity(accounts).available, today, schedules, dues, txns, cats).let { f -> buildJsonObject {
                put("start", f.start); put("days", f.days); put("knownOut", f.knownOut); put("expectedIn", f.expectedIn); put("variable", f.variable); put("dailyVariable", f.dailyVariable)
                put("endWithoutIncome", f.endWithoutIncome); put("endWithIncome", f.endWithIncome); put("lowest", f.lowest); put("lowestDate", f.lowestDate.toString())
                put("events", JsonArray(f.events.map { json(it) })); put("series", pairs(f.series))
            } })
            put("goals", JsonArray(ds["goals"]!!.jsonArray.map { e -> val o = e.jsonObject
                val g = Analytics.goalReport(lng(o["targetPaise"])!!, o["contributions"]!!.jsonArray.map { c -> Analytics.Contribution(lng(c.jsonObject["amountPaise"])!!, millis(str(c.jsonObject["at"]))) }, date(o["targetDate"]), today)
                buildJsonObject { put("saved", g.saved); put("remaining", g.remaining); put("pct", g.pct); put("requiredMonthly", n(g.requiredMonthly)); put("monthlyPace", g.monthlyPace)
                    put("projectedDate", dj(g.projectedDate)); put("onTrack", g.onTrack?.let { JsonPrimitive(it) } ?: JsonNull) } }))
            val classes = ds["classes"]!!.jsonObject.mapValues { str(it.value)!! }
            put("classes", Analytics.spendClasses(txns, cats, classes, r).let { c -> buildJsonObject { put("essential", c.essential); put("discretionary", c.discretionary); put("unclassified", c.unclassified) } })
            put("quality", Analytics.dataQuality(txns).let { q -> buildJsonObject {
                put("bySource", pairs(q.bySource)); put("confidence", buildJsonObject { put("high", q.confidence.high); put("check", q.confidence.check); put("low", q.confidence.low) })
                put("pending", q.pending); put("review", q.review); put("duplicates", q.duplicates); put("uncategorised", q.uncategorised); put("unknownMerchant", q.unknownMerchant)
                put("unmatchedRefunds", q.unmatchedRefunds); put("missingAccount", q.missingAccount); put("total", q.total)
            } })
            put("health", JsonArray(ds["healthCases"]!!.jsonArray.map { e -> val o = e.jsonObject
                json(Analytics.healthScore(Analytics.HealthInput(lng(o["savingsRate"])?.toInt(), lng(o["adherence"])?.toInt(), lng(o["liquidity"])!!, lng(o["emergencyTarget"]),
                    lng(o["essentialMonthly"]), lng(o["utilisation"])?.toInt(), lng(o["burden"])?.toInt(), lng(o["volatility"])?.toInt()))) }))
            // ---- 1.4.0
            val ctx = ds["agentContext"]!!.jsonObject
            val goals = ds["goals"]!!.jsonArray.map { e -> val o = e.jsonObject
                Agents.Goal(str(o["name"])!!, lng(o["targetPaise"])!!, date(o["targetDate"]),
                    o["contributions"]!!.jsonArray.map { c -> Analytics.Contribution(lng(c.jsonObject["amountPaise"])!!, millis(str(c.jsonObject["at"]))) }) }
            val input = Agents.Input(txns + subs, cats, r, today, archives, budgets, cards, rules, lng(ds["avgMonthlyIncome"])!!, goals,
                lng(ctx["unknownMessages"])!!.toInt(), lng(ctx["daysSinceSync"])?.toInt(), lng(ctx["daysSinceBackup"])?.toInt())
            val findings = Agents.run(input)
            put("agents", JsonArray(findings.map { x -> buildJsonObject {
                put("agent", x.agent); put("kind", x.kind); put("severity", x.severity); put("impact", x.impact); put("ref", s(x.ref)); put("values", nums(x.values)) } }))
            put("reports", JsonArray(ds["reportKinds"]!!.jsonArray.map { k ->
                val rep = Agents.buildReport(txns + subs, cats, Agents.reportRange(Agents.ReportKind.valueOf(str(k)!!), today), today, archives, rules, lng(ds["avgMonthlyIncome"])!!)
                buildJsonObject {
                    put("range", json(rep.range)); put("previous", json(rep.previous)); put("complete", rep.complete); put("daysCovered", rep.daysCovered)
                    put("summary", json(rep.summary)); put("previousSummary", json(rep.previousSummary))
                    put("incomeChange", n(rep.incomeChange)); put("expenseChange", n(rep.expenseChange)); put("savingsRateChange", n(rep.savingsRateChange))
                    put("categories", JsonArray(rep.categories.map { c -> buildJsonObject { put("categoryId", c.categoryId); put("amount", c.amount); put("previous", c.previous); put("change", n(c.change)) } }))
                    put("topMerchants", pairs(rep.topMerchants)); put("recurringMonthly", rep.recurringMonthly)
                    put("coverage", buildJsonObject { put("archivedMonths", rep.coverage.archivedMonths); put("pendingCount", rep.coverage.pendingCount)
                        put("pendingAmount", rep.coverage.pendingAmount); put("uncategorised", rep.coverage.uncategorised) })
                }
            }))
            put("findingsKey", Agents.findingsKey(r, findings))
            put("occurrences", JsonArray(ds["occurrenceCases"]!!.jsonArray.map { e -> val a = e.jsonArray
                dj(Analytics.nextOccurrence(LocalDate.parse(str(a[0])), str(a[1])!!, LocalDate.parse(str(a[2])))) }))
            // ---- 1.5.0
            val gs = ds["goals"]!!.jsonArray.map { it.jsonObject }
            fun contribs(o: JsonObject) = o["contributions"]!!.jsonArray.map { c -> Analytics.Contribution(lng(c.jsonObject["amountPaise"])!!, millis(str(c.jsonObject["at"]))) }
            put("goalSimulations", JsonArray(ds["goalSimulations"]!!.jsonArray.map { e -> val a = e.jsonArray; val o = gs[a[0].jsonPrimitive.long.toInt()]
                val x = Analytics.goalSimulation(lng(o["targetPaise"])!!, contribs(o), date(o["targetDate"]), today, a[1].jsonPrimitive.long)
                buildJsonObject { put("monthlyPaise", x.monthlyPaise); put("remaining", x.remaining); put("months", n(x.months)); put("projectedDate", dj(x.projectedDate))
                    put("onTrack", x.onTrack?.let { JsonPrimitive(it) } ?: JsonNull); put("monthsVsTarget", n(x.monthsVsTarget)) } }))
            put("simulatorScales", JsonArray(gs.map { o -> val sc = Analytics.goalSimulatorScale(Analytics.goalReport(lng(o["targetPaise"])!!, contribs(o), date(o["targetDate"]), today))
                buildJsonObject { put("max", sc.max); put("step", sc.step); put("start", sc.start) } }))
            put("heatmaps", JsonArray(ds["heatmapMonths"]!!.jsonArray.map { m -> val h = Analytics.spendHeatmap(txns, DateRange.month(java.time.YearMonth.parse(str(m))), today)
                buildJsonObject { put("range", json(h.range)); put("leadingBlanks", h.leadingBlanks)
                    put("days", JsonArray(h.days.map { x -> buildJsonObject { put("date", x.date.toString()); put("amountPaise", x.amountPaise); put("count", x.count); put("level", x.level); put("future", x.future) } }))
                    put("total", h.total); put("max", h.max); put("spendDays", h.spendDays) } }))
            put("heatmapDays", JsonArray(ds["heatmapDays"]!!.jsonArray.map { d -> JsonArray(Analytics.dayExpenses(txns, LocalDate.parse(str(d))).map { JsonPrimitive(it.id) }) }))
        }
    }

    @Test fun matchesSharedExpectedOutput() {
        val expected = Json.parseToJsonElement(File(root, "expected.json").readText()).jsonObject
        val actual = compute()
        for (key in expected.keys) assertEquals("metric '$key' differs from the web app", expected[key], actual[key])
        assertEquals(expected.keys, actual.keys)
    }

    @Test fun handVerifiedFigures() {
        val r = range(ds["range"]!!); val today = LocalDate.parse(str(ds["today"]))
        val s = Analytics.summary(txns, r)
        assertEquals(3_262_900L, s.grossExpense); assertEquals(3_212_900L, s.netExpense); assertEquals(62, s.savingsRate)
        val b = Analytics.behaviour(txns, cats, r, today)
        assertEquals(160_645L, b.dailyAverage); assertEquals(62_000L, b.medianValue); assertEquals(Analytics.Bucket(80_000, 2), b.night)
        val g = Analytics.budgetSummary(budgets, r, today)
        assertEquals(7_918L, g.safeDaily); assertEquals(1_144_350L, g.projected)
        assertEquals(6_550_000L, Analytics.liquidity(accounts).available)
        // 1.5.0 goal simulator: Europe trip has ₹65,000 left, target June 2027.
        val europe = ds["goals"]!!.jsonArray[0].jsonObject
        val contribs = europe["contributions"]!!.jsonArray.map { c -> Analytics.Contribution(lng(c.jsonObject["amountPaise"])!!, millis(str(c.jsonObject["at"]))) }
        val sim = Analytics.goalSimulation(10_000_000, contribs, LocalDate.of(2027, 6, 30), today, 500_000)
        assertEquals(13, sim.months); assertEquals(LocalDate.of(2027, 12, 20), sim.projectedDate); assertEquals(6, sim.monthsVsTarget); assertEquals(false, sim.onTrack)
        val fast = Analytics.goalSimulation(10_000_000, contribs, LocalDate.of(2027, 6, 30), today, 1_100_000)
        assertEquals(6, fast.months); assertEquals(-1, fast.monthsVsTarget); assertEquals(true, fast.onTrack)
        assertEquals(null, Analytics.goalSimulation(10_000_000, contribs, LocalDate.of(2027, 6, 30), today, 0).months)
        assertEquals(Analytics.SimulatorScale(1_900_000, 50_000, 500_000), Analytics.goalSimulatorScale(Analytics.goalReport(10_000_000, contribs, LocalDate.of(2027, 6, 30), today)))
        // 1.5.0 heatmap: November 2026 starts on a Sunday; 9 spending days ranked into levels 1–4.
        val h = Analytics.spendHeatmap(txns, r, today)
        assertEquals(6, h.leadingBlanks); assertEquals(3_262_900L, h.total); assertEquals(9, h.spendDays)
        assertEquals(mapOf(11 to 1, 10 to 1, 19 to 1, 7 to 2, 8 to 2, 3 to 3, 14 to 3, 12 to 4, 2 to 4), h.days.filter { it.level > 0 }.associate { it.date.dayOfMonth to it.level })
        assertEquals(10, h.days.count { it.future })
        assertEquals(listOf("n02"), Analytics.dayExpenses(txns, LocalDate.of(2026, 11, 2)).map { it.id })
    }
}
