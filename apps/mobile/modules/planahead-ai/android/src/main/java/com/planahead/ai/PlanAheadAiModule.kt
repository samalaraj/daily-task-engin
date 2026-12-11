package com.planahead.ai

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

/**
 * Runs the small AI model (Gemma 3 1B, .litertlm) on the phone with Google LiteRT-LM, for Talk.
 * The same engine as SamalaCare. Everything stays on the phone. One request at a time, on a
 * background thread.
 */
class PlanAheadAiModule : Module() {
  private val worker = Executors.newSingleThreadExecutor()
  private var engine: Engine? = null
  private var loadedPath: String? = null

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No context")

  private fun ramGb(): Double {
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val info = ActivityManager.MemoryInfo()
    am.getMemoryInfo(info)
    return info.totalMem / (1024.0 * 1024.0 * 1024.0)
  }

  private fun engineFor(path: String): Engine {
    val current = engine
    if (current != null && loadedPath == path) return current
    current?.close()
    val e = Engine(EngineConfig(modelPath = path, backend = Backend.CPU(), cacheDir = context.cacheDir.path))
    e.initialize() // can take several seconds; we are on the worker thread
    engine = e
    loadedPath = path
    return e
  }

  override fun definition() = ModuleDefinition {
    Name("PlanAheadAi")

    Function("deviceInfo") {
      val ram = ramGb()
      val abi64 = Build.SUPPORTED_64_BIT_ABIS.isNotEmpty()
      // Same rule as SamalaCare: Android 11+, 64-bit, about 6 GB RAM (reported total is a little under).
      mapOf(
        "ramGb" to ram,
        "abi64" to abi64,
        "sdk" to Build.VERSION.SDK_INT,
        "supported" to (abi64 && Build.VERSION.SDK_INT >= 30 && ram >= 5.3)
      )
    }

    AsyncFunction("generate") { modelPath: String, prompt: String, promise: Promise ->
      worker.execute {
        try {
          val e = engineFor(modelPath)
          val reply = e.createConversation().use { conversation ->
            conversation.sendMessage(prompt).toString()
          }
          promise.resolve(reply)
        } catch (t: Throwable) {
          promise.reject("ERR_AI", t.message ?: "The small AI could not answer", t)
        }
      }
    }

    AsyncFunction("unload") { promise: Promise ->
      worker.execute {
        engine?.close()
        engine = null
        loadedPath = null
        promise.resolve(null)
      }
    }

    OnDestroy {
      worker.execute { engine?.close(); engine = null }
    }
  }
}
