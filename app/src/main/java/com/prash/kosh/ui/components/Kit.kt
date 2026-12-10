package com.prash.kosh.ui.components

import android.provider.Settings
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.ui.theme.Expense
import com.prash.kosh.ui.theme.Income
import com.prash.kosh.ui.theme.forTheme

// ------------------------------------------------------------------ privacy

/** True while the privacy toggle hides amounts (provided at the navigation root from KoshApp.privacy (privacy mode)). */
val LocalHideAmounts = compositionLocalOf { false }
const val HIDDEN_AMOUNT = "₹ ••••"

/** An amount string, or "₹ ••••" while amounts are hidden. */
@Composable
fun hidden(text: String): String = if (LocalHideAmounts.current) HIDDEN_AMOUNT else text

// ------------------------------------------------------------------ motion (spec §6)

/** The phone's "remove animations" accessibility setting (animator duration scale 0). */
@Composable
fun reducedMotion(): Boolean {
    val ctx = LocalContext.current
    return remember { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}

/** Standard 300 ms transition, or none when the user asked for reduced motion. */
@Composable
fun <T> standardSpec(): FiniteAnimationSpec<T> = if (reducedMotion()) snap() else tween(300)

/** Spring with controlled damping (no exaggerated bounce). */
@Composable
fun <T> springSpec(): FiniteAnimationSpec<T> = if (reducedMotion()) snap() else spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMediumLow)

/** Shrinks a pressed card slightly (0.98) for tactile feedback; no bounce. */
fun Modifier.pressFeedback(onClick: () -> Unit): Modifier = composed {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed && !reducedMotion()) 0.98f else 1f, springSpec(), label = "press")
    this.graphicsLayer { scaleX = scale; scaleY = scale }.clickable(interactionSource = source, indication = androidx.compose.material3.ripple(), onClick = onClick)
}

/** A figure that slides/fades to its new value instead of jumping (respects reduced motion and privacy). */
@Composable
fun AnimatedAmount(text: String, style: TextStyle, color: Color = MaterialTheme.colorScheme.onSurface, modifier: Modifier = Modifier, isAmount: Boolean = true) {
    val shown = if (isAmount) hidden(text) else text
    if (reducedMotion()) { Text(shown, modifier, style = style, color = color, maxLines = 1); return }
    AnimatedContent(shown, modifier, transitionSpec = {
        (slideInVertically(tween(280)) { it / 3 } + fadeIn(tween(280))) togetherWith (slideOutVertically(tween(200)) { -it / 3 } + fadeOut(tween(200)))
    }, label = "amount") { Text(it, style = style, color = color, maxLines = 1) }
}

// ------------------------------------------------------------------ building blocks

/**
 * Headline figure with an optional comparison chip. [change] is a whole percent versus the comparable previous
 * period; [goodWhenUp] decides the colour, and the arrow plus words carry the meaning too (not colour alone).
 */
@Composable
fun KpiTile(
    label: String, value: String, modifier: Modifier = Modifier, sub: String? = null, valueColor: Color = MaterialTheme.colorScheme.onSurface,
    change: Int? = null, goodWhenUp: Boolean = true, onClick: (() -> Unit)? = null, isAmount: Boolean = true,
) {
    Card(
        (if (onClick != null) modifier.pressFeedback(onClick) else modifier),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            AnimatedAmount(value, MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), valueColor, isAmount = isAmount)
            if (change != null) ChangeChip(change, goodWhenUp)
            if (sub != null) Text(sub, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2)
        }
    }
}

/** "▲ 12% vs before" in green/red; flat changes are neutral. */
@Composable
fun ChangeChip(change: Int, goodWhenUp: Boolean = true) {
    val up = change > 0
    val good = if (change == 0) null else up == goodWhenUp
    val color = when (good) { true -> Income.forTheme(); false -> Expense.forTheme(); null -> MaterialTheme.colorScheme.onSurfaceVariant }
    val arrow = when { change > 0 -> "▲"; change < 0 -> "▼"; else -> "•" }
    val words = when { change > 0 -> "$change% more than before"; change < 0 -> "${-change}% less than before"; else -> "same as before" }
    Text("$arrow ${kotlin.math.abs(change)}% vs before", fontSize = 11.sp, color = color, fontWeight = FontWeight.Medium,
        modifier = Modifier.semantics { contentDescription = words })
}

/** Rounded progress bar; amber from 80%, red at 100%+. The percentage is also given as text by callers. */
@Composable
fun Progress(percent: Int, modifier: Modifier = Modifier, color: Color? = null) {
    val target = (percent.coerceIn(0, 100)) / 100f
    val animated by animateFloatAsState(target, springSpec(), label = "progress")
    val c = color ?: when { percent >= 100 -> Expense.forTheme(); percent >= 80 -> com.prash.kosh.ui.theme.Warning.forTheme(); else -> MaterialTheme.colorScheme.primary }
    Box(modifier.fillMaxWidth().height(8.dp).background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(6.dp))) {
        Box(Modifier.fillMaxWidth(animated).fillMaxHeight().background(c, RoundedCornerShape(6.dp)))
    }
}

/** Label on the left, value on the right; tappable rows open the details behind them. */
@Composable
fun MetricRow(label: String, value: String, sub: String? = null, valueColor: Color = MaterialTheme.colorScheme.onSurface, onClick: (() -> Unit)? = null) {
    Row(
        (if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).fillMaxWidth().padding(vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (sub != null) Text(sub, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f))
        }
        Text(value, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = valueColor, maxLines = 1)
    }
}
