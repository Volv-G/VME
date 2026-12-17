import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The ingest URL is read from local.properties, which is gitignored,
// rather than written into a source file. This repo is public, and a
// YouTube stream key is a bearer credential: anyone holding it can
// broadcast to the channel. Committing one is also not undoable - it
// stays in the git history and in every clone and fork after that.
//
// Put this line in android/local.properties:
//   vme.streamUrl=rtmps://a.rtmps.youtube.com:443/live2/xxxx-xxxx-xxxx-xxxx
val streamUrl: String = Properties().apply {
    rootProject.file("local.properties").takeIf { it.exists() }
        ?.inputStream()?.use { load(it) }
}.getProperty("vme.streamUrl", "")

android {
    namespace = "works.vme.streamer"
    // 36 is forced by RootEncoder 2.7.5; see kit/versions.toml.
    compileSdk = kit.versions.compileSdk.get().toInt()

    defaultConfig {
        applicationId = "works.vme.streamer"
        // UVCAndroid needs 21+, RootEncoder's extra sources 21+. 24 is the
        // floor for the audio-device routing this harness uses, and no
        // phone that can run a 1080p encoder is below it anyway.
        minSdk = 24
        targetSdk = kit.versions.targetSdk.get().toInt()
        versionCode = 1
        versionName = "0.1-spike"

        buildConfigField("String", "STREAM_URL", "\"$streamUrl\"")
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.toVersion(kit.versions.java.get())
        targetCompatibility = JavaVersion.toVersion(kit.versions.java.get())
    }


    packaging {
        // UVCAndroid ships native libs for several ABIs; nothing here
        // conflicts, but the jni libs are the bulk of the APK.
        jniLibs {
            useLegacyPackaging = false
        }
    }
}

// kotlinOptions.jvmTarget is a hard error in Kotlin 2.3, not a warning.
kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.fromTarget(kit.versions.java.get()))
    }
}

dependencies {
    // Play Services authorization: the only supported way on Android to get a
    // Google access token for a scope. Google's installed-app guide states
    // that custom URI schemes are no longer supported on Android and that
    // loopback redirects are deprecated for mobile, which rules out the
    // AppAuth redirect flows with Google as the provider. It also hands back a
    // short-lived access token and NO refresh token, which is exactly the
    // property the spike doc demands: nothing long-lived to ship or leak.
    implementation("com.google.android.gms:play-services-auth:21.3.0")

    implementation(kit.androidx.core)
    implementation(kit.androidx.activity)

    // The UVC stack. This is the thing being tested; see UvcVideoSource.
    implementation("com.herohan:UVCAndroid:1.0.13")

    // Encoder + RTMP/RTMPS. `extra-sources` is deliberately NOT included:
    // its CameraUvcSource is the 28-line default this spike replaces, and
    // pulling it in would only add a second, worse path to the same place.
    implementation("com.github.pedroSG94.RootEncoder:library:2.7.5")

    // JVM unit tests (src/test): build.cmd testDebugUnitTest
    testImplementation(kit.junit)
}
