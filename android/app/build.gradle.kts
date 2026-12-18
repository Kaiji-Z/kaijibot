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

android {
    namespace = "com.kaiji.launcher"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.kaiji.launcher"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"

        buildConfigField("String", "TERMUX_VERSION", bundledVersion("com.termux"))
        buildConfigField("String", "TAILSCALE_VERSION", bundledVersion("com.tailscale.ipn"))
        buildConfigField("long", "TAILSCALE_VERSION_CODE", bundledVersionCode("com.tailscale.ipn"))
    }

    buildFeatures {
        buildConfig = true
    }

    aaptOptions {
        noCompress("apk")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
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
