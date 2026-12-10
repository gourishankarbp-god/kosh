package com.prash.kosh.ui.screens

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.TransactionsViewModel
import com.prash.kosh.ui.components.reducedMotion

/** Activity tab (spec §4.4): searchable transactions and the Check / Review / duplicate queue, side by side. */
@Composable
fun ActivityScreen(main: MainViewModel, vm: TransactionsViewModel, onOpenTxn: (Long) -> Unit, startOnReview: Boolean = false) {
    var tab by rememberSaveable(startOnReview) { mutableIntStateOf(if (startOnReview) 1 else 0) }
    val pending by main.reviewCount.collectAsState()
    val still = reducedMotion()
    Column(Modifier.fillMaxSize()) {
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp)) {
            SegmentedButton(tab == 0, { tab = 0 }, SegmentedButtonDefaults.itemShape(0, 2)) { Text("Transactions") }
            SegmentedButton(tab == 1, { tab = 1 }, SegmentedButtonDefaults.itemShape(1, 2)) { Text(if (pending > 0) "To review ($pending)" else "To review") }
        }
        AnimatedContent(tab, Modifier.weight(1f), transitionSpec = {
            if (still) fadeIn(tween(0)) togetherWith fadeOut(tween(0))
            else {
                val dir = if (targetState > initialState) 1 else -1
                (slideInHorizontally(tween(300)) { it / 8 * dir } + fadeIn(tween(300))) togetherWith (slideOutHorizontally(tween(250)) { -it / 8 * dir } + fadeOut(tween(200)))
            }
        }, label = "activity") { t ->
            Box(Modifier.fillMaxSize()) { if (t == 0) TransactionsScreen(main, vm, onOpenTxn) else ReviewScreen(main, onOpenTxn) }
        }
    }
}
