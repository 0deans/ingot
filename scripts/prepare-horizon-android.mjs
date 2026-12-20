import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { deflateRawSync } from "node:zlib"

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const ANDROID_CONFIG_PATH = path.join(ROOT_DIR, "src-tauri", "android", "horizon-android.json")
const ANDROID_CONFIG = JSON.parse(fs.readFileSync(ANDROID_CONFIG_PATH, "utf8"))
const HORIZON_ROOT = path.join(
	ROOT_DIR,
	"src-tauri",
	"target",
	"android-prototypes",
	"horizon-android-full",
)
const ANDROID_GENERATED_DIR = path.join(
	ROOT_DIR,
	"src-tauri",
	"gen",
	"android",
	"app",
	"src",
	"main",
)
const HORIZON_PATCH = path.join(ROOT_DIR, "src-tauri", "android", "horizon-android-ingot.patch")
const HORIZON_ACTIVITY = path.join(ROOT_DIR, "src-tauri", "android", "HorizonActivity.kt")
const HORIZON_BOOTSTRAP = path.join(ROOT_DIR, "src-tauri", "android", "horizon_bootstrap.c")
const GAME_VERSION = ANDROID_CONFIG.gameVersion
const HORIZON_TARGET = ANDROID_CONFIG.target
const RUNTIME_ASSET = `horizon-android-mc-${GAME_VERSION}-${ANDROID_CONFIG.abi}.so`

const rootFiles = new Set([
	"attributes.json",
	"block-behaviours.json",
	"cached-collision.nbt",
	"command-registries.json",
	"commands.json",
	"creative-inventory.json",
	"damage-catalog.json",
	"entity-models.json",
	"entity-types.json",
	"facts.json",
	"gameplay-facts.json",
	"horizon-resources.json",
	"items.json",
	"landing-definitions.json",
	"mob-data.json",
	"model-states.json",
	"movement-properties.nbt",
	"occlusion.nbt",
	"player-float-ids.json",
	"registries.json",
	"render-definitions.json",
])

const worldgenBlockFiles = new Set([
	"block-properties.nbt",
	"cached-collision.nbt",
	"cached-support.nbt",
	"survival-rules.json",
	"survival-extra-definitions.json",
	"placement-definitions.json",
	"structure-blocks.json",
])

const crcTable = Array.from({ length: 256 }, (_, index) => {
	let value = index
	for (let bit = 0; bit < 8; bit += 1) {
		value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
	}
	return value >>> 0
})

const writeUInt16 = (buffer, value) => {
	buffer.writeUInt16LE(value, 0)
}

const writeUInt32 = (buffer, value) => {
	buffer.writeUInt32LE(value >>> 0, 0)
}

const crc32 = (data) => {
	let value = 0xffffffff
	for (const byte of data) {
		value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
	}
	return (value ^ 0xffffffff) >>> 0
}

const collectFiles = (directory) => {
	const files = []
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		const absolutePath = path.join(directory, entry.name)
		if (entry.isDirectory()) {
			files.push(...collectFiles(absolutePath))
			continue
		}
		if (entry.isFile()) {
			files.push(absolutePath)
		}
	}
	return files
}

const isGeneratedEngineFile = (relativePath) => {
	const segments = relativePath.split("/")
	if (segments.length === 1) {
		return rootFiles.has(segments[0])
	}
	if (
		relativePath === "biome-parameters/nether.json" ||
		relativePath === "biome-parameters/overworld.json" ||
		relativePath === "worldgen/biome_parameters/nether.json" ||
		relativePath === "worldgen/biome_parameters/overworld.json"
	) {
		return true
	}
	if (
		segments.length === 3 &&
		segments[0] === "worldgen" &&
		segments[1] === "blocks" &&
		worldgenBlockFiles.has(segments[2])
	) {
		return true
	}
	return relativePath === "worldgen/block_flags.json"
}

const prepareEngineData = () => {
	const resourcesDirectory = path.join(HORIZON_ROOT, ".local", "horizon-client", GAME_VERSION)
	const resourcesManifest = path.join(resourcesDirectory, "horizon-resources.json")
	if (!fs.existsSync(resourcesManifest) || !fs.statSync(resourcesManifest).isFile()) {
		throw new Error(
			`Horizon resource preparation did not create ${resourcesManifest}. Check the Android preparation output above.`,
		)
	}
	const requiredStructures = path.join(
		resourcesDirectory,
		"worldgen",
		"blocks",
		"structure-blocks.json",
	)
	if (!fs.existsSync(requiredStructures) || !fs.statSync(requiredStructures).isFile()) {
		throw new Error(
			"Horizon Android resource generation is missing structure transforms; rerun tools/android_prepare.py.",
		)
	}

	const candidates = collectFiles(resourcesDirectory)
	const selected = candidates
		.map((absolutePath) => ({
			absolutePath,
			relativePath: path.relative(resourcesDirectory, absolutePath).split(path.sep).join("/"),
		}))
		.filter(({ relativePath }) => isGeneratedEngineFile(relativePath))
		.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
	const fingerprint = createHash("sha256")
		.update(
			selected
				.map(({ absolutePath, relativePath }) => {
					const stat = fs.statSync(absolutePath)
					return `${relativePath}:${stat.size}:${stat.mtimeMs}\n`
				})
				.join(""),
		)
		.digest("hex")
	const localDirectory = path.join(HORIZON_ROOT, ".local", "android")
	const outputPath = path.join(localDirectory, "engine-data.zip")
	const fingerprintPath = path.join(localDirectory, "engine-data.fingerprint")
	fs.mkdirSync(localDirectory, { recursive: true })
	if (fs.existsSync(outputPath) && fs.existsSync(fingerprintPath)) {
		if (fs.readFileSync(fingerprintPath, "utf8") === fingerprint) {
			return outputPath
		}
	}

	const entries = []
	const centralDirectory = []
	let offset = 0
	for (const { absolutePath, relativePath } of selected) {
		const name = Buffer.from(relativePath, "utf8")
		const input = fs.readFileSync(absolutePath)
		const compressed = deflateRawSync(input, { level: 1 })
		const checksum = crc32(input)
		const localHeader = Buffer.alloc(30)
		writeUInt32(localHeader.subarray(0, 4), 0x04034b50)
		writeUInt16(localHeader.subarray(4, 6), 20)
		writeUInt16(localHeader.subarray(6, 8), 0x0800)
		writeUInt16(localHeader.subarray(8, 10), 8)
		writeUInt16(localHeader.subarray(10, 12), 0)
		writeUInt16(localHeader.subarray(12, 14), 33)
		writeUInt32(localHeader.subarray(14, 18), checksum)
		writeUInt32(localHeader.subarray(18, 22), compressed.length)
		writeUInt32(localHeader.subarray(22, 26), input.length)
		writeUInt16(localHeader.subarray(26, 28), name.length)
		writeUInt16(localHeader.subarray(28, 30), 0)
		entries.push(localHeader, name, compressed)

		const directoryHeader = Buffer.alloc(46)
		writeUInt32(directoryHeader.subarray(0, 4), 0x02014b50)
		writeUInt16(directoryHeader.subarray(4, 6), 20)
		writeUInt16(directoryHeader.subarray(6, 8), 20)
		writeUInt16(directoryHeader.subarray(8, 10), 0x0800)
		writeUInt16(directoryHeader.subarray(10, 12), 8)
		writeUInt16(directoryHeader.subarray(12, 14), 0)
		writeUInt16(directoryHeader.subarray(14, 16), 33)
		writeUInt32(directoryHeader.subarray(16, 20), checksum)
		writeUInt32(directoryHeader.subarray(20, 24), compressed.length)
		writeUInt32(directoryHeader.subarray(24, 28), input.length)
		writeUInt16(directoryHeader.subarray(28, 30), name.length)
		writeUInt16(directoryHeader.subarray(30, 32), 0)
		writeUInt16(directoryHeader.subarray(32, 34), 0)
		writeUInt16(directoryHeader.subarray(34, 36), 0)
		writeUInt16(directoryHeader.subarray(36, 38), 0)
		writeUInt32(directoryHeader.subarray(38, 42), 0)
		writeUInt32(directoryHeader.subarray(42, 46), offset)
		centralDirectory.push(directoryHeader, name)
		offset += localHeader.length + name.length + compressed.length
	}

	const centralOffset = offset
	const centralSize = centralDirectory.reduce((total, item) => total + item.length, 0)
	const endRecord = Buffer.alloc(22)
	writeUInt32(endRecord.subarray(0, 4), 0x06054b50)
	writeUInt16(endRecord.subarray(4, 6), 0)
	writeUInt16(endRecord.subarray(6, 8), 0)
	writeUInt16(endRecord.subarray(8, 10), selected.length)
	writeUInt16(endRecord.subarray(10, 12), selected.length)
	writeUInt32(endRecord.subarray(12, 16), centralSize)
	writeUInt32(endRecord.subarray(16, 20), centralOffset)
	writeUInt16(endRecord.subarray(20, 22), 0)
	const temporaryPath = `${outputPath}.partial`
	fs.writeFileSync(temporaryPath, Buffer.concat([...entries, ...centralDirectory, endRecord]))
	if (fs.existsSync(outputPath)) {
		fs.rmSync(outputPath)
	}
	fs.renameSync(temporaryPath, outputPath)
	fs.writeFileSync(fingerprintPath, `${fingerprint}\n`)
	return outputPath
}

const run = (command, args, options = {}) => {
	const result = spawnSync(command, args, {
		cwd: options.cwd ?? ROOT_DIR,
		encoding: "utf8",
		stdio: options.stdio ?? "inherit",
		env: options.env ?? process.env,
	})
	if (result.error) {
		throw result.error
	}
	if (result.status !== 0) {
		throw new Error(`${command} exited with status ${result.status ?? "unknown"}`)
	}
	return result.stdout?.trim() ?? ""
}

const findPython = () => {
	const candidates =
		process.platform === "win32"
			? [
					{ command: "py", prefix: ["-3"] },
					{ command: "python3", prefix: [] },
					{ command: "python", prefix: [] },
				]
			: [
					{ command: "python3", prefix: [] },
					{ command: "python3.13", prefix: [] },
					{ command: "python3.12", prefix: [] },
					{ command: "python3.11", prefix: [] },
					{ command: "python", prefix: [] },
				]
	if (process.platform === "win32" && process.env.LOCALAPPDATA) {
		const localPythonRoot = path.join(process.env.LOCALAPPDATA, "Programs", "Python")
		if (fs.existsSync(localPythonRoot)) {
			const installedPythonDirectories = fs
				.readdirSync(localPythonRoot, { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && /^Python\d+$/.test(entry.name))
				.map((entry) => path.join(localPythonRoot, entry.name, "python.exe"))
			candidates.push(...installedPythonDirectories.map((command) => ({ command, prefix: [] })))
		}
	}
	for (const candidate of candidates) {
		const probe = spawnSync(
			candidate.command,
			[...candidate.prefix, "-c", "import sys; print(sys.version_info >= (3, 11))"],
			{
				encoding: "utf8",
				stdio: "pipe",
			},
		)
		if (probe.status === 0 && probe.stdout?.trim() === "True") {
			return candidate
		}
	}
	throw new Error(
		"Horizon Android needs Python 3.11 or newer for the first resource preparation. Install Python, then rerun pnpm android:dev.",
	)
}

const applyHorizonPatch = () => {
	if (!fs.existsSync(path.join(HORIZON_ROOT, ".git"))) {
		fs.mkdirSync(path.dirname(HORIZON_ROOT), { recursive: true })
		run("git", [
			"clone",
			"--filter=blob:none",
			"--no-checkout",
			ANDROID_CONFIG.repository,
			HORIZON_ROOT,
		])
		run("git", ["fetch", "--depth", "1", "origin", ANDROID_CONFIG.commit], { cwd: HORIZON_ROOT })
		run("git", ["checkout", "--detach", ANDROID_CONFIG.commit], { cwd: HORIZON_ROOT })
	}
	const head = run("git", ["rev-parse", "HEAD"], { cwd: HORIZON_ROOT, stdio: "pipe" })
	if (head !== ANDROID_CONFIG.commit) {
		const dirty = run("git", ["status", "--porcelain", "--untracked-files=no"], {
			cwd: HORIZON_ROOT,
			stdio: "pipe",
		})
		if (dirty.length > 0) {
			throw new Error(
				"Horizon Android source has local edits; refusing to replace the pinned source checkout.",
			)
		}
		run("git", ["fetch", "--depth", "1", "origin", ANDROID_CONFIG.commit], { cwd: HORIZON_ROOT })
		run("git", ["checkout", "--detach", ANDROID_CONFIG.commit], { cwd: HORIZON_ROOT })
	}
	const patchCheck = spawnSync("git", ["apply", "--check", HORIZON_PATCH], {
		cwd: HORIZON_ROOT,
		stdio: "pipe",
	})
	if (patchCheck.status === 0) {
		run("git", ["apply", HORIZON_PATCH], { cwd: HORIZON_ROOT })
		return
	}
	const reverseCheck = spawnSync("git", ["apply", "--reverse", "--check", HORIZON_PATCH], {
		cwd: HORIZON_ROOT,
		stdio: "pipe",
	})
	if (reverseCheck.status !== 0) {
		throw new Error(
			"The maintained Horizon Android patch does not apply to its pinned source revision.",
		)
	}
}

const addActivityToManifest = () => {
	const manifestPath = path.join(ANDROID_GENERATED_DIR, "AndroidManifest.xml")
	if (!fs.existsSync(manifestPath)) {
		throw new Error(
			"Android project is missing; run pnpm tauri android init before pnpm android:dev.",
		)
	}
	let manifest = fs.readFileSync(manifestPath, "utf8")
	if (!manifest.includes("android.permission.VIBRATE")) {
		manifest = manifest.replace(
			"<application",
			'<uses-permission android:name="android.permission.VIBRATE" />\n\n    <application',
		)
	}
	if (!manifest.includes("dev.horizon.android.HorizonActivity")) {
		const activity = `
        <activity
            android:name="dev.horizon.android.HorizonActivity"
            android:exported="false"
            android:process=":horizon"
            android:screenOrientation="sensorLandscape"
            android:configChanges="orientation|screenSize|smallestScreenSize|uiMode|locale|fontScale|layoutDirection|keyboardHidden|keyboard|density|screenLayout"
            android:windowSoftInputMode="adjustResize"
            android:theme="@style/Theme.ingot">
            <meta-data
                android:name="android.app.lib_name"
                android:value="horizon_android" />
        </activity>`
		manifest = manifest.replace("</application>", `${activity}\n    </application>`)
	}
	const normalizedManifest = manifest.replace(/^[\t ]+$/gm, "")
	fs.writeFileSync(manifestPath, normalizedManifest, "utf8")
}

const resolveNdkDirectory = (sdkRoot) => {
	const envNdk = process.env.NDK_HOME?.trim()
	if (envNdk && fs.existsSync(envNdk) && fs.statSync(envNdk).isDirectory()) {
		return envNdk
	}
	const ndkRoot = path.join(sdkRoot, "ndk")
	const ndkVersions = fs.existsSync(ndkRoot)
		? fs.readdirSync(ndkRoot).filter((name) => fs.statSync(path.join(ndkRoot, name)).isDirectory())
		: []
	if (ndkVersions.length === 0) {
		throw new Error(`Android NDK was not found under ${ndkRoot}.`)
	}
	ndkVersions.sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
	return path.join(ndkRoot, ndkVersions[ndkVersions.length - 1])
}

const stageHorizonAndroid = () => {
	const sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
	if (!sdkRoot && !process.env.NDK_HOME) {
		throw new Error(
			"ANDROID_HOME, ANDROID_SDK_ROOT, or NDK_HOME must point to the Android SDK/NDK.",
		)
	}
	const ndkDirectory = resolveNdkDirectory(sdkRoot ?? "")
	const ndkPrebuiltName =
		process.platform === "win32"
			? "windows-x86_64"
			: process.platform === "darwin"
				? "darwin-x86_64"
				: "linux-x86_64"
	const ndkBin = path.join(ndkDirectory, "toolchains", "llvm", "prebuilt", ndkPrebuiltName, "bin")
	const compilerSuffix = process.platform === "win32" ? ".cmd" : ""
	const clang = path.join(ndkBin, `aarch64-linux-android28-clang${compilerSuffix}`)
	const nativeClang = path.join(ndkBin, `clang${process.platform === "win32" ? ".exe" : ""}`)
	const clangxx = path.join(ndkBin, `aarch64-linux-android28-clang++${compilerSuffix}`)
	const ar = path.join(ndkBin, `llvm-ar${process.platform === "win32" ? ".exe" : ""}`)
	const cargoTarget = HORIZON_TARGET.replaceAll("-", "_")
	const env = {
		...process.env,
		...(sdkRoot ? { ANDROID_HOME: sdkRoot } : {}),
		CARGO_TARGET_DIR: path.join(HORIZON_ROOT, "target"),
		CARGO_PROFILE_DEV_DEBUG: "0",
		HORIZON_ANDROID_PUBLIC: "1",
		PATH: [ndkBin, process.env.PATH].filter(Boolean).join(path.delimiter),
		[`CC_${cargoTarget}`]: clang,
		[`CXX_${cargoTarget}`]: clangxx,
		[`AR_${cargoTarget}`]: ar,
		[`CARGO_TARGET_${cargoTarget.toUpperCase()}_LINKER`]: clang,
	}
	run("rustup", ["target", "add", HORIZON_TARGET], { cwd: HORIZON_ROOT })
	run(
		"cargo",
		["build", "-p", "horizon-android", "--target", HORIZON_TARGET, "--profile", "fast"],
		{
			cwd: HORIZON_ROOT,
			env,
		},
	)

	const runtimeLibraryPath = path.join(
		HORIZON_ROOT,
		"target",
		HORIZON_TARGET,
		"fast",
		"libhorizon_android.so",
	)
	const runtimeAssetDirectory = path.join(
		ROOT_DIR,
		"src-tauri",
		"target",
		"android-prototypes",
		"horizon-runtime",
	)
	const runtimeAssetPath = path.join(runtimeAssetDirectory, RUNTIME_ASSET)
	const assetPath = prepareEngineData()
	const jniDirectory = path.join(ANDROID_GENERATED_DIR, "jniLibs", ANDROID_CONFIG.abi)
	const assetsDirectory = path.join(ANDROID_GENERATED_DIR, "assets")
	const bundledRuntimeDirectory = path.join(assetsDirectory, "horizon-runtime")
	const bundledRuntimePath = path.join(bundledRuntimeDirectory, "libhorizon_runtime.so")
	const javaDirectory = path.join(ANDROID_GENERATED_DIR, "java", "dev", "horizon", "android")
	fs.mkdirSync(jniDirectory, { recursive: true })
	fs.mkdirSync(assetsDirectory, { recursive: true })
	fs.mkdirSync(javaDirectory, { recursive: true })
	fs.mkdirSync(runtimeAssetDirectory, { recursive: true })
	const libraryDestination = path.join(jniDirectory, "libhorizon_android.so")
	fs.copyFileSync(runtimeLibraryPath, runtimeAssetPath)
	run(path.join(ndkBin, `llvm-strip${process.platform === "win32" ? ".exe" : ""}`), [
		"--strip-unneeded",
		runtimeAssetPath,
	])
	run(nativeClang, [
		"--target=aarch64-linux-android28",
		"-shared",
		"-fPIC",
		"-O2",
		"-Wall",
		"-Wextra",
		"-Werror",
		"-Wl,--no-undefined",
		HORIZON_BOOTSTRAP,
		"-landroid",
		"-llog",
		"-ldl",
		"-o",
		libraryDestination,
	])
	run(path.join(ndkBin, `llvm-strip${process.platform === "win32" ? ".exe" : ""}`), [
		"--strip-unneeded",
		libraryDestination,
	])
	fs.copyFileSync(assetPath, path.join(assetsDirectory, "engine-data.zip"))
	const bundleDevelopmentRuntime =
		process.argv.includes("--dev") || process.env.TAURI_ENV_DEBUG === "true"
	if (bundleDevelopmentRuntime) {
		fs.mkdirSync(bundledRuntimeDirectory, { recursive: true })
		fs.copyFileSync(runtimeAssetPath, bundledRuntimePath)
	} else if (fs.existsSync(bundledRuntimePath)) {
		fs.rmSync(bundledRuntimePath)
	}
	fs.copyFileSync(
		path.join(HORIZON_ROOT, "LICENSE"),
		path.join(assetsDirectory, "Horizon-LICENSE.txt"),
	)
	fs.copyFileSync(
		path.join(HORIZON_ROOT, "THIRD_PARTY_NOTICES.md"),
		path.join(assetsDirectory, "Horizon-THIRD-PARTY-NOTICES.txt"),
	)
	fs.copyFileSync(HORIZON_ACTIVITY, path.join(javaDirectory, "HorizonActivity.kt"))
	addActivityToManifest()
}

const main = () => {
	console.log(
		`Preparing Horizon Android ${GAME_VERSION} (${ANDROID_CONFIG.commit.slice(0, 12)})...`,
	)
	applyHorizonPatch()
	const preparedResources = path.join(
		HORIZON_ROOT,
		".local",
		"horizon-client",
		GAME_VERSION,
		"horizon-resources.json",
	)
	if (!fs.existsSync(preparedResources)) {
		const python = findPython()
		console.log(
			"Preparing Horizon's generated Minecraft resources. The first run downloads the pinned Minecraft inputs and Java 25.",
		)
		run(python.command, [...python.prefix, "tools/android_prepare.py"], { cwd: HORIZON_ROOT })
	}
	stageHorizonAndroid()
	console.log(`Horizon Android bootstrap, game data, and ${RUNTIME_ASSET} release asset are ready.`)
}

try {
	main()
} catch (error) {
	console.error(
		"Horizon Android preparation failed:",
		error instanceof Error ? error.message : String(error),
	)
	process.exitCode = 1
}
