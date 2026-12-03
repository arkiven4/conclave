package dev.conclave

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

@Composable
internal fun PrimaryButton(
    onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    contentPadding: PaddingValues = PaddingValues(horizontal = 16.dp),
    content: @Composable RowScope.() -> Unit,
) = WebButton(onClick, modifier, enabled, Web.accentInk, Web.accent, Web.accent,
    Web.buttonHeight, contentPadding, content)

@Composable
internal fun OutlineButton(
    onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) = WebButton(onClick, modifier, enabled, Web.text, Color.Transparent, Web.borderStrong,
    Web.buttonHeight, PaddingValues(horizontal = 16.dp), content)

@Composable
internal fun QuietButton(
    onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    contentPadding: PaddingValues = PaddingValues(horizontal = 8.dp),
    content: @Composable RowScope.() -> Unit,
) = WebButton(onClick, modifier, enabled, Web.accent, Color.Transparent, Color.Transparent,
    Web.rowHeight, contentPadding, content)

@Composable
internal fun WebButton(
    onClick: () -> Unit, modifier: Modifier, enabled: Boolean,
    ink: Color, fill: Color, stroke: Color, height: Dp, padding: PaddingValues,
    content: @Composable RowScope.() -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    Row(
        modifier.heightIn(min = height).alpha(if (enabled) 1f else .6f)
            .background(fill, Web.control)
            .border(Web.stroke, if (focused) Web.accent else stroke, Web.control)
            .onFocusChanged { focused = it.isFocused }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(padding),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(LocalContentColor provides ink) {
            ProvideTextStyle(webText(14, FontWeight.SemiBold, 20)) { content() }
        }
    }
}

@Composable
internal fun WebField(
    value: String, onValueChange: (String) -> Unit, modifier: Modifier = Modifier,
    enabled: Boolean = true, label: String = "", placeholder: @Composable (() -> Unit)? = null,
    singleLine: Boolean = false, minLines: Int = 1, maxLines: Int = Int.MAX_VALUE,
    suffix: @Composable (() -> Unit)? = null, isError: Boolean = false,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default, keyboardActions: KeyboardActions = KeyboardActions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    height: Dp = Web.fieldHeight, dark: Boolean = false,
) {
    var focused by remember { mutableStateOf(false) }
    BasicTextField(value, onValueChange, modifier.fieldFocus(label) { focused = it }, enabled = enabled,
        textStyle = webText(if (dark) 13 else 15, line = 22).copy(color = if (dark) Color.White else Web.text),
        cursorBrush = SolidColor(if (dark) Web.brand else Web.accent),
        singleLine = singleLine, minLines = minLines, maxLines = maxLines,
        keyboardOptions = keyboardOptions, keyboardActions = keyboardActions, visualTransformation = visualTransformation,
        decorationBox = { inner ->
            FieldDecoration(label, value.isEmpty(), focused, enabled, singleLine, isError, height, dark, placeholder, suffix, inner)
        })
}

@Composable
internal fun WebField(
    value: TextFieldValue, onValueChange: (TextFieldValue) -> Unit, modifier: Modifier = Modifier,
    placeholder: @Composable (() -> Unit)? = null, singleLine: Boolean = false,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default, keyboardActions: KeyboardActions = KeyboardActions.Default,
) {
    var focused by remember { mutableStateOf(false) }
    BasicTextField(value, onValueChange, modifier.onFocusChanged { focused = it.isFocused },
        textStyle = webText(15, line = 22).copy(color = Web.text), cursorBrush = SolidColor(Web.accent),
        singleLine = singleLine, keyboardOptions = keyboardOptions, keyboardActions = keyboardActions,
        decorationBox = { inner ->
            FieldDecoration("", value.text.isEmpty(), focused, true, singleLine, false, Web.fieldHeight, false,
                placeholder, null, inner)
        })
}

private fun Modifier.fieldFocus(label: String, onFocus: (Boolean) -> Unit) =
    onFocusChanged { onFocus(it.isFocused) }.then(
        if (label.isEmpty()) Modifier else Modifier.semantics { contentDescription = label },
    )

@Composable
private fun FieldDecoration(
    label: String, empty: Boolean, focused: Boolean, enabled: Boolean, singleLine: Boolean, error: Boolean,
    height: Dp, dark: Boolean, placeholder: @Composable (() -> Unit)?, suffix: @Composable (() -> Unit)?,
    inner: @Composable () -> Unit,
) {
    val border = when {
        error -> Web.errorInk
        focused && dark -> Web.brand
        focused -> Web.accent
        dark -> Color.White.copy(alpha = .16f)
        else -> Web.borderStrong
    }
    Column(verticalArrangement = Arrangement.spacedBy(Web.fieldGap)) {
        if (label.isNotEmpty()) Text(label, style = webText(14))
        Row(
            Modifier.heightIn(min = height).alpha(if (enabled) 1f else .6f)
                .background(if (dark) Color.White.copy(alpha = .08f) else Web.surface, Web.control)
                .border(Web.stroke, border, Web.control)
                .padding(horizontal = if (dark) 8.dp else Web.fieldInset, vertical = if (singleLine) 0.dp else 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (empty && placeholder != null) CompositionLocalProvider(
                    LocalContentColor provides if (dark) Web.sideText else Web.muted,
                ) {
                    ProvideTextStyle(webText(if (dark) 13 else 15, line = 22)) { placeholder() }
                }
                inner()
            }
            suffix?.invoke()
        }
    }
}

@Composable
internal fun SelectBox(
    label: String, value: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
) {
    Column(modifier.width(IntrinsicSize.Max), verticalArrangement = Arrangement.spacedBy(Web.fieldGap)) {
        if (label.isNotEmpty()) Text(label, style = webText(14))
        WebButton(onClick, Modifier.widthIn(min = 112.dp).fillMaxWidth(), enabled, Web.text, Web.surface, Web.borderStrong,
            Web.selectHeight, PaddingValues(horizontal = Web.fieldInset)) {
            Text(value, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = webText(15))
            WebIcon("M6 9l6 6 6-6", Web.text, Modifier.size(14.dp))
        }
    }
}

@Composable
internal fun WebMenu(expanded: Boolean, onDismissRequest: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    DropdownMenu(expanded, onDismissRequest, shape = Web.control, containerColor = Web.surface, tonalElevation = 0.dp,
        shadowElevation = 0.dp, border = BorderStroke(Web.stroke, Web.border), content = content)
}

@Composable
internal fun WebMenuItem(
    text: @Composable () -> Unit, onClick: () -> Unit, enabled: Boolean = true,
    leadingIcon: @Composable (() -> Unit)? = null, trailingIcon: @Composable (() -> Unit)? = null,
) {
    DropdownMenuItem(text, onClick, Modifier.heightIn(max = Web.buttonHeight), enabled = enabled,
        leadingIcon = leadingIcon, trailingIcon = trailingIcon)
}


@Composable
internal fun <T> WorkGrid(items: List<T>, content: @Composable (T, Modifier) -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = ((maxWidth.value + 16) / 296).toInt().coerceIn(1, items.size.coerceAtLeast(1))
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            items.chunked(columns).forEach { group ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    group.forEach { item -> content(item, Modifier.weight(1f)) }
                    repeat(columns - group.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}


@Composable
internal fun WorkPageHeading(title: String, lead: String = "", action: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Bottom) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Head(title)
            if (lead.isNotEmpty()) Meta(lead)
        }
        action()
    }
}
