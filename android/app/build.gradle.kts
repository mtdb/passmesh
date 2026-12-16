plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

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
        versionCode = 1
        versionName = "0.1.0"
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
    implementation(libs.camera.camera2)
    implementation(libs.camera.core)
    implementation(libs.camera.lifecycle)
    implementation(libs.camera.view)
    implementation(libs.zxing)

    testImplementation(libs.junit)

    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
}
