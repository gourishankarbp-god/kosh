package com.prash.kosh.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Kosh 2.0 design tokens: light electric blue (spec §5.1). Keep in step with the CSS variables in web/src/styles.css.
 */
object KoshTokens {
    val Primary = Color(0xFF2785F5)      // primary actions, active tabs, links, chart emphasis
    val DarkBlue = Color(0xFF1456B8)     // pressed / selected, strong emphasis
    val Background = Color(0xFFF2F7FF)   // app background
    val Surface = Color(0xFFFFFFFF)      // cards and sheets
    val TextPrimary = Color(0xFF172B4D)
    val TextSecondary = Color(0xFF718096)
    val Success = Color(0xFF16A477)
    val Warning = Color(0xFFF0A43A)
    val Error = Color(0xFFE65C68)
    val Border = Color(0xFFE5EDF7)
}

// Semantic money colours used across screens.
val Income = KoshTokens.Success
val Expense = KoshTokens.Error
val Warning = KoshTokens.Warning
val Neutral = KoshTokens.TextSecondary
val Invest = KoshTokens.DarkBlue

private val Light = lightColorScheme(
    primary = KoshTokens.Primary, onPrimary = Color.White,
    primaryContainer = Color(0xFFDCEBFF), onPrimaryContainer = Color(0xFF0B3E86),
    secondary = KoshTokens.DarkBlue, onSecondary = Color.White,
    secondaryContainer = Color(0xFFE3EEFF), onSecondaryContainer = Color(0xFF0B3E86),
    tertiary = KoshTokens.Success, onTertiary = Color.White,
    background = KoshTokens.Background, onBackground = KoshTokens.TextPrimary,
    surface = KoshTokens.Surface, onSurface = KoshTokens.TextPrimary,
    surfaceVariant = Color(0xFFEAF2FD), onSurfaceVariant = KoshTokens.TextSecondary,
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color(0xFFF8FBFF), surfaceContainer = Color.White,
    surfaceContainerHigh = Color(0xFFEEF4FD), surfaceContainerHighest = Color(0xFFE6EEFA),
    outline = Color(0xFFC9D6E8), outlineVariant = KoshTokens.Border,
    error = KoshTokens.Error, onError = Color.White,
)

/** Blue-tinted dark variant; light stays the default. */
private val Dark = darkColorScheme(
    primary = Color(0xFF6AAEFF), onPrimary = Color(0xFF00315F),
    primaryContainer = Color(0xFF12407A), onPrimaryContainer = Color(0xFFD6E7FF),
    secondary = Color(0xFF8DB8F5), onSecondary = Color(0xFF0B2A55),
    secondaryContainer = Color(0xFF1C3A66), onSecondaryContainer = Color(0xFFD6E7FF),
    tertiary = Color(0xFF4FD1A1),
    background = Color(0xFF0D1524), onBackground = Color(0xFFE3EAF5),
    surface = Color(0xFF142034), onSurface = Color(0xFFE3EAF5),
    surfaceVariant = Color(0xFF1C2A42), onSurfaceVariant = Color(0xFF9AA9C0),
    surfaceContainerLowest = Color(0xFF0D1524), surfaceContainerLow = Color(0xFF111B2D), surfaceContainer = Color(0xFF142034),
    surfaceContainerHigh = Color(0xFF1A273D), surfaceContainerHighest = Color(0xFF203049),
    outline = Color(0xFF34465F), outlineVariant = Color(0xFF24344D),
    error = Color(0xFFFF8A93),
)

private val KoshShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp), small = RoundedCornerShape(10.dp), medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(18.dp), extraLarge = RoundedCornerShape(24.dp),
)

private val KoshType = Typography().let { t ->
    t.copy(
        headlineSmall = t.headlineSmall.copy(fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp),
        titleLarge = t.titleLarge.copy(fontWeight = FontWeight.Bold),
        titleMedium = t.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        titleSmall = t.titleSmall.copy(fontWeight = FontWeight.SemiBold),
        labelMedium = t.labelMedium.copy(letterSpacing = 0.2.sp),
    )
}

/** [mode] is SYSTEM (follow the phone), LIGHT or DARK. */
@Composable
fun KoshTheme(mode: String = "SYSTEM", content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isDark(mode)) Dark else Light, shapes = KoshShapes, typography = KoshType, content = content)
}

@Composable
fun isDark(mode: String): Boolean = when (mode) {
    "DARK" -> true
    "LIGHT" -> false
    else -> isSystemInDarkTheme()
}

/** Lightens a fixed accent on dark backgrounds so amounts stay easy to read. */
@Composable
fun Color.forTheme(): Color =
    if (MaterialTheme.colorScheme.background.luminance() < 0.5f) lerp(this, Color.White, 0.30f) else this

/** Fixed palette for category charts, led by the brand blue; order matches the share ranking. */
val ChartPalette = listOf(
    Color(0xFF2785F5), Color(0xFF16A477), Color(0xFFF0A43A), Color(0xFFE65C68), Color(0xFF7B61FF),
    Color(0xFF1BA5B8), Color(0xFF1456B8), Color(0xFFA0AEC0),
)
