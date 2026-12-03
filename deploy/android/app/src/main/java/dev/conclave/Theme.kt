package dev.conclave

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.LocalTonalElevationEnabled
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal object Web {
    val background = Color.White
    val surface = Color.White
    val surface2 = Color(0xFFF6F7F8)
    val border = Color(0xFFE3E5E8)
    val borderStrong = Color(0xFFC9CED6)
    val text = Color(0xFF2B2F36)
    val muted = Color(0xFF6B7280)
    val accent = Color(0xFF0B7480)
    val accentHover = Color(0xFF095F69)
    val accentInk = Color.White
    val brand = Color(0xFFF0B44C)
    val brandInk = Color(0xFFC98A12)
    val ok = Color(0xFF1F8A5B)
    val working = Color(0xFF2F80C0)
    val error = Color(0xFFD24B4E)
    val chrome = Color(0xFF0E2A30)
    val side = Color(0xFF15393F)
    val sideText = Color.White.copy(alpha = .64f)
    val errorFill = Color(0xFFFDE8EC)
    val errorStroke = Color(0xFFF5B5C4)
    val errorInk = Color(0xFFA01043)
    val successFill = Color(0xFFE3F4EE)
    val successStroke = Color(0xFF9FD8C3)
    val successInk = Color(0xFF00573F)
    val control = RoundedCornerShape(4.dp)
    val row = RoundedCornerShape(6.dp)
    val panel = RoundedCornerShape(8.dp)
    val headerHeight = 44.dp
    val railWidth = 65.dp
    val desktop = 761.dp
    val buttonHeight = 40.dp
    val smallButtonHeight = 36.dp
    val rowHeight = 32.dp
    val fieldHeight = 40.dp
    val selectHeight = 44.dp
    val fieldInset = 12.dp
    val fieldGap = 6.dp
    val stroke = 1.dp
    val sans = FontFamily(
        Font(R.font.open_sans_regular, FontWeight.Normal),
        Font(R.font.open_sans_semibold, FontWeight.SemiBold),
        Font(R.font.open_sans_bold, FontWeight.Bold),
    )
    val mono = FontFamily(Font(R.font.jetbrains_mono_regular))
}

internal fun webText(size: Int, weight: FontWeight = FontWeight.Normal, line: Int = size + 4) =
    TextStyle(fontFamily = Web.sans, fontSize = size.sp, fontWeight = weight, lineHeight = line.sp)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConclaveTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = Web.accent, onPrimary = Web.accentInk, primaryContainer = Web.surface2,
            onPrimaryContainer = Web.text, secondary = Web.accent, onSecondary = Web.accentInk,
            secondaryContainer = Web.surface2, onSecondaryContainer = Web.text,
            background = Web.background, onBackground = Web.text, surface = Web.surface, onSurface = Web.text,
            surfaceVariant = Web.surface2, onSurfaceVariant = Web.muted,
            surfaceContainer = Web.surface, surfaceContainerHigh = Web.surface,
            outline = Web.borderStrong, outlineVariant = Web.border, error = Web.errorInk,
            errorContainer = Web.errorFill, onErrorContainer = Web.errorInk,
        ),
        typography = Typography(
            displayLarge = webText(32, FontWeight.Bold),
            displayMedium = webText(28, FontWeight.SemiBold),
            displaySmall = webText(26, FontWeight.Bold),
            headlineLarge = webText(26, FontWeight.Bold, 36),
            headlineMedium = webText(24, FontWeight.Bold, 32),
            headlineSmall = webText(22, FontWeight.Bold, 30),
            titleLarge = webText(18, FontWeight.Bold, 25),
            titleMedium = webText(16, FontWeight.Bold, 22),
            titleSmall = webText(14, FontWeight.Bold, 20),
            bodyLarge = webText(15, line = 23),
            bodyMedium = webText(14, line = 20),
            bodySmall = webText(13, line = 18),
            labelLarge = webText(14, FontWeight.SemiBold, 20),
            labelMedium = webText(12, line = 17),
            labelSmall = webText(11, line = 16),
        ),
        shapes = Shapes(extraSmall = Web.control, small = Web.control, medium = Web.panel,
            large = Web.panel, extraLarge = Web.panel),
    ) {
        CompositionLocalProvider(
            LocalMinimumInteractiveComponentSize provides 0.dp,
            LocalRippleConfiguration provides null,
            LocalTonalElevationEnabled provides false,
            content = content,
        )
    }
}

@Composable
internal fun Page(title: String, lead: String = "", action: @Composable (() -> Unit)? = null, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            Modifier.widthIn(max = 880.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            if (action == null && lead.isEmpty()) Text(title, style = MaterialTheme.typography.headlineLarge)
            else WorkPageHeading(title, lead) { action?.invoke() }
            content()
        }
    }
}
