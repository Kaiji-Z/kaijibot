import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The bundled installers are pinned in one place, bundles.lock.json, and read here at build time
// so the app can tell an outdated Tailscale from the bundled one without opening the APK.
val bundledApks: List<Map<String, Any>> = (JsonSlurper().parse(rootProject.file("bundles.lock.json")) as List<*>)
    .map { entry -> (entry as Map<*, *>).entries.associate { (key, value) -> key.toString() to value as Any } }

fun bundledVersion(packageName: String): String = "\"${bundledApks.first { it["package"] == packageName }["version"]}\""

fun bundledVersionCode(packageName: String): String =
    "${(bundledApks.first { it["package"] == packageName }["versionCode"] as Number).toLong()}L"

// The launcher's own version tracks the repo: versionName is the release the APK was built from,
// versionCode counts main's commits, so every build of a newer main is an upgrade and an update
// installs over the old one without uninstalling (a build of the same commit has the same code,
// which Android still replaces when the signature matches).
val repoRoot = rootProject.file("..")
val launcherVersionName: String = run {
    val parsed = JsonSlurper().parse(File(repoRoot, "package.json")) as Map<*, *>
    parsed["version"]?.toString() ?: "0.0.0"
}
val launcherVersionCode: Int = try {
    val process = ProcessBuilder("git", "rev-list", "--count", "HEAD").directory(repoRoot).start()
    process.inputStream.bufferedReader().readText().trim().toIntOrNull() ?: 1
} catch (_: Exception) {
    1
}

// One fixed release key is what makes updates install over the installed app: a debug build is
// signed with whichever ephemeral key the build machine generated, and Android refuses to update
// across signatures (the launcher had to be uninstalled first — fixed 2026-12-26). CI carries the
// key in secrets and points these env vars at it; without them (a local build) the release falls
// back to the debug key so the build still runs. Losing the release key means uninstalling again —
// the operator keeps the only backup.
val launcherStorePath: String? = System.getenv("KAIJIBOT_LAUNCHER_KEYSTORE")
val launcherStorePassword: String? = System.getenv("KAIJIBOT_LAUNCHER_STORE_PASSWORD")
// Existence, not just non-blank: CI sets the env even when no secret decoded a key file.
val launcherSigningReady =
    !launcherStorePath.isNullOrBlank() && !launcherStorePassword.isNullOrBlank() && file(launcherStorePath).isFile

android {
    namespace = "com.kaiji.launcher"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.kaiji.launcher"
        minSdk = 26
        targetSdk = 34
        versionCode = launcherVersionCode
        versionName = launcherVersionName

        buildConfigField("String", "TERMUX_VERSION", bundledVersion("com.termux"))
        buildConfigField("String", "TERMUX_BOOT_VERSION", bundledVersion("com.termux.boot"))
        buildConfigField("String", "TERMUX_API_VERSION", bundledVersion("com.termux.api"))
        buildConfigField("String", "TAILSCALE_VERSION", bundledVersion("com.tailscale.ipn"))
        buildConfigField("long", "TAILSCALE_VERSION_CODE", bundledVersionCode("com.tailscale.ipn"))
    }

    buildFeatures {
        buildConfig = true
    }

    aaptOptions {
        noCompress("apk")
    }

    signingConfigs {
        if (launcherSigningReady) {
            create("launcher") {
                storeFile = file(launcherStorePath!!)
                storePassword = launcherStorePassword
                keyAlias = "kaijibot-launcher"
                keyPassword = launcherStorePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (launcherSigningReady) "launcher" else "debug")
        }
    }

    lint {
        // The release APK ships from CI; a fatal lint finding must not break the update path.
        checkReleaseBuilds = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")

    // Unified entry (see android/README.md): gateway WebSocket, Ed25519 device signing, QR scanning.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.bouncycastle:bcprov-jdk18on:1.78.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    testImplementation("junit:junit:4.13.2")
    // Real org.json on the JVM (android.jar only carries throwing stubs).
    testImplementation("org.json:json:20231013")
}
