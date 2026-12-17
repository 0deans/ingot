const fs = require("node:fs")
const path = require("node:path")

const ROOT_DIR = path.resolve(__dirname, "..")
const CODE_SCANNER_ARTIFACT = "com.google.android.gms:play-services-code-scanner"
const CODE_SCANNER_VERSION = "16.1.0"
const CODE_SCANNER_DEP_KTS = `    implementation("${CODE_SCANNER_ARTIFACT}:${CODE_SCANNER_VERSION}")`
const CODE_SCANNER_DEP_GROOVY = `    implementation '${CODE_SCANNER_ARTIFACT}:${CODE_SCANNER_VERSION}'`

function patchManifestContent(manifest) {
	const lineEnding = manifest.includes("\r\n") ? "\r\n" : "\n"
	let updated = manifest
	let changed = false

	const permissions = [
		'<uses-permission android:name="android.permission.INTERNET" />',
		'<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
		'<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />',
		'<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />',
		'<uses-permission android:name="android.permission.WAKE_LOCK" />',
		'<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
		'<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />',
		'<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
		'<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
	]

	const missingPerms = permissions.filter((p) => !updated.includes(p))
	if (missingPerms.length > 0) {
		updated = updated.replace(
			"<application",
			`    ${missingPerms.join(`${lineEnding}    `)}${lineEnding}${lineEnding}    <application`,
		)
		changed = true
		console.log(`Injected ${missingPerms.length} permissions into AndroidManifest.xml`)
	}

	const serviceTag = [
		"",
		"        <service",
		'            android:name=".ServerHostService"',
		'            android:foregroundServiceType="specialUse"',
		'            android:exported="false">',
		"            <property",
		'                android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"',
		'                android:value="Hosting dedicated local and tunneled Minecraft game server on device"/>',
		"        </service>",
		"    </application>",
	].join(lineEnding)

	if (!updated.includes("ServerHostService")) {
		updated = updated.replace(/[ \t]*<\/application>/, serviceTag)
		changed = true
		console.log("Injected ServerHostService into AndroidManifest.xml")
	}

	const barcodeMetadataTag = [
		"",
		"        <meta-data",
		'            android:name="com.google.mlkit.vision.DEPENDENCIES"',
		'            android:value="barcode_ui" />',
		"    </application>",
	].join(lineEnding)

	if (!updated.includes("com.google.mlkit.vision.DEPENDENCIES")) {
		updated = updated.replace(/[ \t]*<\/application>/, barcodeMetadataTag)
		changed = true
		console.log("Injected ML Kit barcode UI metadata into AndroidManifest.xml")
	}

	if (!updated.includes("windowSoftInputMode")) {
		updated = updated.replace(
			'android:name=".MainActivity"',
			`android:windowSoftInputMode="adjustResize"${lineEnding}            android:name=".MainActivity"`,
		)
		changed = true
		console.log("Injected windowSoftInputMode into AndroidManifest.xml")
	}

	// Release builds must unpack the bundled binaries (PRoot, Pumpkin, playit) to
	// nativeLibraryDir: they're executed, and Android can't run them from inside the APK
	if (!updated.includes("android:extractNativeLibs")) {
		updated = updated.replace(
			"<application",
			`<application${lineEnding}        android:extractNativeLibs="true"`,
		)
		changed = true
		console.log("Injected extractNativeLibs into AndroidManifest.xml")
	}

	if (!updated.includes("android:allowBackup")) {
		updated = updated.replace(
			"<application",
			`<application${lineEnding}        android:allowBackup="false"`,
		)
		changed = true
		console.log("Injected allowBackup=false into AndroidManifest.xml")
	}

	const trimmed = updated.replace(/[ \t]+(?=\r?\n|$)/g, "")
	if (trimmed !== updated) {
		updated = trimmed
		changed = true
	}

	return { content: updated, changed }
}

function patchAppBuildGradleContent(content, isKotlinDsl) {
	if (content.includes(CODE_SCANNER_ARTIFACT)) {
		return { content, changed: false }
	}

	const depLine = isKotlinDsl ? CODE_SCANNER_DEP_KTS : CODE_SCANNER_DEP_GROOVY
	const lineEnding = content.includes("\r\n") ? "\r\n" : "\n"
	const dependenciesPattern = /(dependencies\s*\{[ \t]*(?:\r?\n))/

	if (dependenciesPattern.test(content)) {
		const updated = content.replace(dependenciesPattern, `$1${depLine}${lineEnding}`)
		return { content: updated, changed: true }
	}

	const separator = content.endsWith("\n") ? "" : lineEnding
	const updated = `${content}${separator}${lineEnding}dependencies {${lineEnding}${depLine}${lineEnding}}${lineEnding}`
	return { content: updated, changed: true }
}

function patchAppBuildGradle(androidGenDir) {
	const ktsPath = path.join(androidGenDir, "app", "build.gradle.kts")
	const groovyPath = path.join(androidGenDir, "app", "build.gradle")
	const target = fs.existsSync(ktsPath)
		? { filePath: ktsPath, isKotlinDsl: true }
		: fs.existsSync(groovyPath)
			? { filePath: groovyPath, isKotlinDsl: false }
			: null

	if (!target) {
		return false
	}

	const original = fs.readFileSync(target.filePath, "utf8")
	const patched = patchAppBuildGradleContent(original, target.isKotlinDsl)
	if (patched.changed) {
		fs.writeFileSync(target.filePath, patched.content, "utf8")
		console.log(`Injected ${CODE_SCANNER_ARTIFACT} into ${path.basename(target.filePath)}`)
	}
	return patched.changed
}

function main(rootDir = ROOT_DIR) {
	const androidGenDir = path.join(rootDir, "src-tauri", "gen", "android")
	const androidAppDir = path.join(androidGenDir, "app", "src", "main")
	const javaPkgDir = path.join(androidAppDir, "java", "me", "odean", "ingot")
	const manifestPath = path.join(androidAppDir, "AndroidManifest.xml")
	const jniArm64Dir = path.join(androidAppDir, "jniLibs", "arm64-v8a")

	console.log("Preparing Android project configuration...")

	if (!fs.existsSync(androidGenDir)) {
		console.error("Android project not found at:", androidGenDir)
		console.error("Please run `pnpm tauri android init` first.")
		process.exit(1)
	}

	// 1. Copy Kotlin Foreground Service, MainActivity, and RemoteIdentityKeystore
	fs.mkdirSync(javaPkgDir, { recursive: true })
	for (const kotlinFile of [
		"ServerHostService.kt",
		"MainActivity.kt",
		"RemoteIdentityKeystore.kt",
	]) {
		const src = path.join(rootDir, "src-tauri", "android", kotlinFile)
		const dest = path.join(javaPkgDir, kotlinFile)
		if (fs.existsSync(src)) {
			fs.copyFileSync(src, dest)
			console.log(`Copied ${kotlinFile} ->`, dest)
		}
	}

	// 2. Patch AndroidManifest.xml & app/build.gradle(.kts)
	if (fs.existsSync(manifestPath)) {
		const manifest = fs.readFileSync(manifestPath, "utf8")
		const patched = patchManifestContent(manifest)
		if (patched.changed) {
			fs.writeFileSync(manifestPath, patched.content, "utf8")
		}
	}
	patchAppBuildGradle(androidGenDir)

	// 3. Bundled binaries: PRoot and its libraries (committed in src-tauri/android/jniLibs,
	// see the README there). Everything else runs through PRoot and is downloaded on use.
	const bundledDir = path.join(rootDir, "src-tauri", "android", "jniLibs", "arm64-v8a")
	if (fs.existsSync(bundledDir)) {
		fs.mkdirSync(jniArm64Dir, { recursive: true })
		for (const name of fs.readdirSync(bundledDir)) {
			fs.copyFileSync(path.join(bundledDir, name), path.join(jniArm64Dir, name))
		}
		console.log("Copied bundled PRoot libraries")
		// Binaries earlier versions bundled; left behind they'd still go into the APK
		for (const stale of ["libpumpkin.so", "libplayit.so"]) {
			fs.rmSync(path.join(jniArm64Dir, stale), { force: true })
		}
	}

	const resDir = path.join(androidAppDir, "res")

	// 4. App icon (ingot) and name. `tauri android init` generates the default Tauri
	// icon, so copy our adaptive icon set over it and drop Tauri's vector drawables.
	const iconSrcDir = path.join(rootDir, "src-tauri", "icons", "android")
	if (fs.existsSync(iconSrcDir)) {
		fs.cpSync(iconSrcDir, resDir, { recursive: true })
		for (const stale of [
			path.join("drawable-v24", "ic_launcher_foreground.xml"),
			path.join("drawable", "ic_launcher_background.xml"),
		]) {
			fs.rmSync(path.join(resDir, stale), { force: true })
		}
		console.log("Copied ingot launcher icons")
	}
	const stringsPath = path.join(resDir, "values", "strings.xml")
	if (fs.existsSync(stringsPath)) {
		const strings = fs
			.readFileSync(stringsPath, "utf8")
			.replace(
				/(<string name="(?:app_name|main_activity_title)">)[^<]*(<\/string>)/g,
				'$1"Ingot"$2',
			)
		fs.writeFileSync(stringsPath, strings, "utf8")
	}

	// 5. Ensure dark theme background for status bar & navigation bar
	const colorsPath = path.join(resDir, "values", "colors.xml")
	if (fs.existsSync(colorsPath)) {
		let colors = fs.readFileSync(colorsPath, "utf8")
		if (!colors.includes('name="background"')) {
			colors = colors.replace(
				"</resources>",
				'    <color name="background">#09090b</color>\n</resources>',
			)
			fs.writeFileSync(colorsPath, colors, "utf8")
		}
	}
	for (const valuesFolder of ["values", "values-night"]) {
		const themesPath = path.join(resDir, valuesFolder, "themes.xml")
		if (fs.existsSync(themesPath)) {
			let themes = fs.readFileSync(themesPath, "utf8")
			if (!themes.includes("android:windowBackground")) {
				themes = themes.replace(
					'<style name="Theme.ingot" parent="Theme.MaterialComponents.DayNight.NoActionBar">',
					'<style name="Theme.ingot" parent="Theme.MaterialComponents.DayNight.NoActionBar">\n        <item name="android:windowBackground">@color/background</item>',
				)
				fs.writeFileSync(themesPath, themes, "utf8")
			}
		}
	}

	// 6. Ensure Cargo.toml includes staticlib and cdylib required for Android
	const cargoTomlPath = path.join(rootDir, "src-tauri", "Cargo.toml")
	if (fs.existsSync(cargoTomlPath)) {
		let cargoToml = fs.readFileSync(cargoTomlPath, "utf8")
		if (!cargoToml.includes('"cdylib"') || !cargoToml.includes('"staticlib"')) {
			cargoToml = cargoToml.replace(
				/crate-type\s*=\s*\[[^\]]*\]/,
				'crate-type = ["staticlib", "cdylib", "rlib"]',
			)
			fs.writeFileSync(cargoTomlPath, cargoToml, "utf8")
			console.log("Updated Cargo.toml crate-type for Android build")
		}
	}

	console.log("Android project prepared successfully!")
}

if (require.main === module) {
	try {
		main()
	} catch (err) {
		console.error("Error preparing Android:", err)
		process.exit(1)
	}
}

module.exports = {
	CODE_SCANNER_ARTIFACT,
	CODE_SCANNER_VERSION,
	patchManifestContent,
	patchAppBuildGradleContent,
	patchAppBuildGradle,
	prepareAndroidProject: main,
}
