plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// One version for every client, from the repository's VERSION file. The
// version code must grow with each release: MAJOR * 10000 + MINOR * 100 + PATCH.
val passmeshVersion: String = rootDir.parentFile.resolve("VERSION").readText().trim()
val passmeshVersionCode: Int =
    Regex("""(\d+)\.(\d{1,2})\.(\d{1,2})""").matchEntire(passmeshVersion)?.destructured?.let {
        (major, minor, patch) ->
        major.toInt() * 10000 + minor.toInt() * 100 + patch.toInt()
    } ?: error("VERSION must be MAJOR.MINOR.PATCH, with MINOR and PATCH below 100")

android {
    namespace = "io.github.mtdb.passmesh"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    ndkVersion = "30.0.16248370"

    defaultConfig {
        applicationId = "io.github.mtdb.passmesh"
        minSdk = 33
        targetSdk = 37
        versionCode = passmeshVersionCode
        versionName = passmeshVersion
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    lint {
        warningsAsErrors = true
        abortOnError = true
        lintConfig = file("lint.xml")
    }

    // The instrumented tests read the sample vault, which is created by the Go
    // tests and never committed.
    sourceSets {
        getByName("androidTest") {
            optionalProperty("passmesh.sample")?.let { assets.directories.add(it) }
        }
    }
}

fun optionalProperty(name: String): String? = providers.gradleProperty(name).orNull

// The shared reader core is Go code, bound for Android with gomobile.
val repositoryRoot: File = rootDir.parentFile
val goCore = layout.buildDirectory.file("go/core.aar")
val buildGoCore =
    tasks.register<Exec>("buildGoCore") {
        description = "Builds the Go reader core as an Android library."
        val script = repositoryRoot.resolve("scripts/build-android-core.sh")
        inputs.file(script)
        inputs
            .files(
                fileTree(repositoryRoot) {
                    include("go.mod", "go.sum", "mobile/**/*.go", "internal/**/*.go")
                    exclude("**/*_test.go")
                }
            )
            .withPathSensitivity(PathSensitivity.RELATIVE)
        outputs.file(goCore)
        workingDir(repositoryRoot)
        environment(
            "ANDROID_NDK_HOME",
            androidComponents.sdkComponents.ndkDirectory.get().asFile.path,
        )
        commandLine(script.path, goCore.get().asFile.path)
    }

// JVM unit tests need the shared examples and the sample vault, and fail
// without them (docs/android.md, section 6).
tasks.withType<Test>().configureEach {
    listOf("passmesh.testdata", "passmesh.sample").forEach { name ->
        optionalProperty(name)?.let { systemProperty(name, it) }
    }
}

// ktfmt checks the Kotlin layout like gofmt; ktfmtFormat applies it.
val ktfmt = configurations.create("ktfmt")
val kotlinSources =
    fileTree(rootDir) {
        include("**/*.kt", "**/*.kts")
        exclude("**/build/**", ".gradle/**")
    }

fun ktfmtTask(name: String, vararg options: String) =
    tasks.register<JavaExec>(name) {
        group = "formatting"
        classpath = ktfmt
        mainClass.set("com.facebook.ktfmt.cli.Main")
        args(listOf("--kotlinlang-style", *options) + kotlinSources.files.map { it.path })
    }

ktfmtTask("ktfmtCheck", "--dry-run", "--set-exit-if-changed")

ktfmtTask("ktfmtFormat")

dependencies {
    ktfmt(libs.ktfmt)
    implementation(files(goCore).builtBy(buildGoCore))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.autofill)
    implementation(libs.camera.camera2)
    implementation(libs.camera.core)
    implementation(libs.camera.lifecycle)
    implementation(libs.camera.view)
    implementation(libs.zxing)

    testImplementation(libs.junit)

    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
}
