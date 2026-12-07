package com.prash.kosh.engine

/** Income-tax sections per category (same defaults as web/src/v2.ts DEFAULT_TAX). Own choices override; "" = none. */
object Tax {
    val DEFAULTS = mapOf(
        "investments.lic" to "80C", "insurance.life" to "80C", "investments.retirement" to "80C", "education" to "80C",
        "insurance.health" to "80D", "health.lab" to "80D", "housing.rent" to "HRA", "income.interest" to "80TTA",
    )
    val SECTIONS = listOf("80C", "80D", "80E", "80G", "80TTA", "24B", "HRA")

    fun sectionOf(categoryId: String?, parentOf: (String) -> String?, own: Map<String, String>): String? {
        var c = categoryId
        while (c != null) {
            own[c]?.let { return it.ifEmpty { null } }
            DEFAULTS[c]?.let { return it }
            c = parentOf(c)
        }
        return null
    }
}
