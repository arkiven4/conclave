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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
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
}

internal fun webText(size: Int, weight: FontWeight = FontWeight.Normal, line: Int = size + 4) =
    TextStyle(fontFamily = FontFamily.SansSerif, fontSize = size.sp, fontWeight = weight, lineHeight = line.sp)

@Composable
internal fun ConclaveTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = Web.accent, onPrimary = Web.accentInk, primaryContainer = Web.surface2,
            onPrimaryContainer = Web.text, secondary = Web.accent, onSecondary = Web.accentInk,
            secondaryContainer = Web.surface2, onSecondaryContainer = Web.text,
            background = Web.background, onBackground = Web.text, surface = Web.surface, onSurface = Web.text,
            surfaceVariant = Web.surface2, onSurfaceVariant = Web.muted,
            surfaceContainer = Web.surface, surfaceContainerHigh = Web.surface2,
            outline = Web.borderStrong, outlineVariant = Web.border, error = Web.errorInk,
            errorContainer = Web.errorFill, onErrorContainer = Web.errorInk,
        ),
        typography = Typography(
            headlineMedium = webText(26, FontWeight.SemiBold),
            headlineSmall = webText(20, FontWeight.SemiBold),
            titleLarge = webText(18, FontWeight.SemiBold),
            titleMedium = webText(16, FontWeight.Bold),
            bodyLarge = webText(15, line = 23), bodyMedium = webText(14), bodySmall = webText(13),
            labelLarge = webText(14, FontWeight.SemiBold), labelMedium = webText(12), labelSmall = webText(12),
        ),
        shapes = Shapes(extraSmall = Web.control, small = Web.control, medium = Web.panel,
            large = Web.panel, extraLarge = Web.panel),
        content = content,
    )
}

@Composable
internal fun Page(title: String, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            Modifier.widthIn(max = 880.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Text(title, style = MaterialTheme.typography.headlineMedium)
            content()
        }
    }
}

@Composable
internal fun Coming(title: String, step: String = "A4") {
    Page(title) { Text("Coming in $step", color = Web.muted) }
}
