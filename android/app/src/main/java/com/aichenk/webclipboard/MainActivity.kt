package com.aichenk.webclipboard

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val model by viewModels<HomeViewModel>()
    private val settings = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode != RESULT_OK && model.home == null) finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                model.foreground(::openSettings)
            }
        }
        setContent {
            ClipboardTheme {
                Surface(Modifier.fillMaxSize()) {
                    val home = model.home
                    if (home == null) {
                        Box(contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    } else key(home) {
                        HomeScreen(home, ::openSettings)
                    }
                }
            }
        }
    }

    private fun openSettings() {
        settings.launch(Intent(this, SettingsActivity::class.java))
    }
}
