package com.birubhai.queue.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Same palette as the patient website.
private val Light = lightColorScheme(
    primary = Color(0xFF0F6257), onPrimary = Color.White,
    primaryContainer = Color(0xFFD5E8E4), onPrimaryContainer = Color(0xFF0B211D),
    secondaryContainer = Color(0xFFE3E9E8), onSecondaryContainer = Color(0xFF17201F),
    background = Color(0xFFF6F7F7), surface = Color(0xFFF6F7F7), onSurface = Color(0xFF17201F),
    onSurfaceVariant = Color(0xFF48524F), surfaceContainer = Color.White, surfaceContainerHigh = Color.White,
    outlineVariant = Color(0xFFDDE1E1), error = Color(0xFFA3362B),
)
private val Dark = darkColorScheme(
    primary = Color(0xFF6CC3B4), onPrimary = Color(0xFF0B211D),
    primaryContainer = Color(0xFF1F3D38), onPrimaryContainer = Color(0xFFD5E8E4),
    secondaryContainer = Color(0xFF2C3331), onSecondaryContainer = Color(0xFFE8ECEA),
    background = Color(0xFF121514), surface = Color(0xFF121514), onSurface = Color(0xFFE8ECEA),
    onSurfaceVariant = Color(0xFFBCC4C2), surfaceContainer = Color(0xFF1A1F1E), surfaceContainerHigh = Color(0xFF232927),
    outlineVariant = Color(0xFF2C3331), error = Color(0xFFEE8F84),
)

@Composable
fun QueueTheme(content: @Composable () -> Unit) =
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) Dark else Light, content = content)
