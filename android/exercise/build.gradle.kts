plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
val handoff = providers.gradleProperty("tocHandoff").orNull == "true"
android {
    buildFeatures { buildConfig = true }
    namespace = "com.mandonothing.ops.exercise"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.mandonothing.ops.exercise"
        if (handoff) applicationIdSuffix = ".handoff"
        buildConfigField("boolean", "HANDOFF", handoff.toString())
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0-test"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    sourceSets.getByName("main").java.srcDir("../app/src/main/java/com/mandonothing/ops/operator")
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
kotlin { jvmToolchain(17) }
dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
