import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CONFIG_PATH = path.join(ROOT_DIR, "src-tauri", "android", "java-android.json")
const CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"))
const WORK_ROOT = path.join(ROOT_DIR, "src-tauri", "target", "android-prototypes", "mojo-java")
const MOJO_DIR = path.join(WORK_ROOT, "MojoLauncher")
const LTW_DIR = path.join(WORK_ROOT, "LTW")
const BUILD_DIR = path.join(WORK_ROOT, "build-arm64")
const LTW_BUILD_DIR = path.join(WORK_ROOT, "build-ltw-arm64")
const ANDROID_MAIN_DIR = path.join(ROOT_DIR, "src-tauri", "gen", "android", "app", "src", "main")
const JNI_LIBS_DIR = path.join(ANDROID_MAIN_DIR, "jniLibs", CONFIG.abi)
const JAVA_DIR = path.join(ANDROID_MAIN_DIR, "java")
const ASSETS_DIR = path.join(ANDROID_MAIN_DIR, "assets")
const BRIDGE_JAVA_SRC = path.join(ROOT_DIR, "src-tauri", "android", "java-bridge")

const STAGED_LIBRARIES = [
	"libmojoexec.so",
	"liblinkerhook.so",
	"libfopenhook.so",
	"libmojort.so",
	"libglfw.so",
	"libSDL3.so",
	"libmojoawt.so",
	"libawt_headless.so",
	"libawt_xawt.so",
]

const PREBUILT_MOJO_LIBRARIES = ["libjnidispatch.so", "libfreetype.so", "libgl4es_114.so"]
const PREBUILT_MOJO_AAR_LIBRARIES = [
	{ aar: "shaderc.aar", entry: "jni/arm64-v8a/libshaderc.so", outName: "libshaderc.so" },
	{
		aar: "spvc.aar",
		entry: "jni/arm64-v8a/libspirv-cross-c-shared.so",
		outName: "libspirv-cross-c-shared.so",
	},
]

const run = (command, args, options = {}) => {
	const result = spawnSync(command, args, {
		cwd: options.cwd ?? ROOT_DIR,
		stdio: options.stdio ?? "inherit",
		env: options.env ?? process.env,
		encoding: "utf8",
	})
	if (result.error) {
		throw result.error
	}
	if (result.status !== 0) {
		throw new Error(`${command} exited with status ${result.status ?? "unknown"}`)
	}
	return result.stdout?.trim() ?? ""
}

const resolveNdkDirectory = () => {
	const envNdk = process.env.NDK_HOME?.trim()
	if (envNdk && fs.existsSync(envNdk) && fs.statSync(envNdk).isDirectory()) {
		return envNdk
	}
	const sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
	if (!sdkRoot) {
		throw new Error("ANDROID_HOME, ANDROID_SDK_ROOT, or NDK_HOME must be set.")
	}
	const ndkRoot = path.join(sdkRoot, "ndk")
	const versions = fs.existsSync(ndkRoot)
		? fs.readdirSync(ndkRoot).filter((name) => {
				return fs.statSync(path.join(ndkRoot, name)).isDirectory()
			})
		: []
	if (versions.length === 0) {
		throw new Error(`Android NDK was not found under ${ndkRoot}.`)
	}
	versions.sort((left, right) => {
		return left.localeCompare(right, undefined, { numeric: true })
	})
	return path.join(ndkRoot, versions[versions.length - 1])
}

const findCmakeBinary = () => {
	const sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
	if (sdkRoot) {
		const cmakeRoot = path.join(sdkRoot, "cmake")
		if (fs.existsSync(cmakeRoot)) {
			const versions = fs.readdirSync(cmakeRoot).sort((left, right) => {
				return right.localeCompare(left, undefined, { numeric: true })
			})
			for (const version of versions) {
				const exe = process.platform === "win32" ? "cmake.exe" : "cmake"
				const candidate = path.join(cmakeRoot, version, "bin", exe)
				if (fs.existsSync(candidate)) {
					return candidate
				}
			}
		}
	}
	return "cmake"
}

const findNinjaBinary = () => {
	const sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
	if (sdkRoot) {
		const cmakeRoot = path.join(sdkRoot, "cmake")
		if (fs.existsSync(cmakeRoot)) {
			const versions = fs.readdirSync(cmakeRoot).sort((left, right) => {
				return right.localeCompare(left, undefined, { numeric: true })
			})
			for (const version of versions) {
				const exe = process.platform === "win32" ? "ninja.exe" : "ninja"
				const candidate = path.join(cmakeRoot, version, "bin", exe)
				if (fs.existsSync(candidate)) {
					return candidate
				}
			}
		}
	}
	return null
}

const ensureRepoAtCommit = (dir, repository, commit, markerFile = "CMakeLists.txt") => {
	if (!fs.existsSync(path.join(dir, ".git"))) {
		fs.mkdirSync(path.dirname(dir), { recursive: true })
		run("git", ["clone", "--filter=blob:none", "--no-checkout", repository, dir])
	}
	const head = spawnSync("git", ["rev-parse", "HEAD"], {
		cwd: dir,
		encoding: "utf8",
		stdio: "pipe",
	})
	const hasWorktree = fs.existsSync(path.join(dir, markerFile))
	if (head.status === 0 && head.stdout.trim() === commit && hasWorktree) {
		return
	}
	if (head.status !== 0 || head.stdout.trim() !== commit) {
		run("git", ["fetch", "--depth", "1", "origin", commit], { cwd: dir })
	}
	run("git", ["checkout", "--force", "--detach", commit], { cwd: dir })
}

const copyJavaTree = (srcDir, destDir) => {
	if (!fs.existsSync(srcDir)) {
		throw new Error(`Expected Java source directory does not exist: ${srcDir}`)
	}
	fs.mkdirSync(destDir, { recursive: true })
	fs.cpSync(srcDir, destDir, {
		recursive: true,
		filter: (sourcePath) => {
			if (fs.statSync(sourcePath).isDirectory()) {
				return true
			}
			return sourcePath.endsWith(".java") || sourcePath.endsWith(".kt")
		},
	})
}

const extractAarEntry = (aarPath, entryPath, destination) => {
	if (process.platform === "win32") {
		const escapedAar = aarPath.replaceAll("'", "''")
		const escapedEntry = entryPath.replaceAll("'", "''")
		const escapedDest = destination.replaceAll("'", "''")
		run(
			"powershell",
			[
				"-NoProfile",
				"-Command",
				`Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [IO.Compression.ZipFile]::OpenRead('${escapedAar}'); try { $e = $zip.GetEntry('${escapedEntry}'); if (-not $e) { throw 'Missing AAR entry: ${escapedEntry}' }; [IO.Compression.ZipFileExtensions]::ExtractToFile($e, '${escapedDest}', $true) } finally { $zip.Dispose() }`,
			],
			{ stdio: "pipe" },
		)
		return
	}
	run("unzip", ["-j", "-o", aarPath, entryPath, "-d", path.dirname(destination)], { stdio: "pipe" })
}

const resolveNdkByVersionOrDefault = (preferredVersion) => {
	const sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
	if (sdkRoot && preferredVersion) {
		const candidate = path.join(sdkRoot, "ndk", preferredVersion)
		if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
			return candidate
		}
	}
	return resolveNdkDirectory()
}

const findBuiltLibrary = (root, name) => {
	const stack = [root]
	while (stack.length > 0) {
		const current = stack.pop()
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			const full = path.join(current, entry.name)
			if (entry.isDirectory()) {
				stack.push(full)
				continue
			}
			if (entry.isFile() && entry.name === name) {
				return full
			}
		}
	}
	return null
}

const verifyPageAlignment = (readelf, soPath, expectedAlignment) => {
	const output = run(readelf, ["-l", "-W", soPath], { stdio: "pipe" })
	const lines = output.split(/\r?\n/)
	let foundLoad = false
	for (const line of lines) {
		if (!line.trim().startsWith("LOAD")) {
			continue
		}
		foundLoad = true
		const match = line.trim().match(/0x([0-9a-fA-F]+)$/)
		if (!match) {
			throw new Error(`Could not parse PT_LOAD alignment line for ${soPath}: ${line}`)
		}
		const align = Number.parseInt(match[1], 16)
		if (align < expectedAlignment) {
			throw new Error(
				`${path.basename(soPath)} has PT_LOAD alignment 0x${align.toString(16)} (< 0x${expectedAlignment.toString(16)})`,
			)
		}
	}
	if (!foundLoad) {
		throw new Error(`Could not inspect PT_LOAD segments for ${soPath}`)
	}
}

const main = () => {
	console.log(
		`Preparing MojoLauncher Java Android bridge (${CONFIG.mojoLauncher.tag} / ${CONFIG.mojoLauncher.commit.slice(0, 12)})...`,
	)
	const ndkDir = resolveNdkDirectory()
	const cmake = findCmakeBinary()
	const ninja = findNinjaBinary()
	const toolchainFile = path.join(ndkDir, "build", "cmake", "android.toolchain.cmake")
	const ndkPrebuilt =
		process.platform === "win32"
			? "windows-x86_64"
			: process.platform === "darwin"
				? "darwin-x86_64"
				: "linux-x86_64"
	const readelf = path.join(
		ndkDir,
		"toolchains",
		"llvm",
		"prebuilt",
		ndkPrebuilt,
		"bin",
		`llvm-readelf${process.platform === "win32" ? ".exe" : ""}`,
	)

	ensureRepoAtCommit(
		MOJO_DIR,
		CONFIG.mojoLauncher.repository,
		CONFIG.mojoLauncher.commit,
		"settings.gradle",
	)
	const jniRoot = path.join(MOJO_DIR, "app_mojo", "src", "main", "jni")
	for (const [name, spec] of Object.entries(CONFIG.mojoLauncher.submodules)) {
		ensureRepoAtCommit(path.join(jniRoot, name), spec.repository, spec.commit, "CMakeLists.txt")
	}

	const configureArgs = [
		"-S",
		jniRoot,
		"-B",
		BUILD_DIR,
		`-DCMAKE_TOOLCHAIN_FILE=${toolchainFile}`,
		`-DANDROID_ABI=${CONFIG.abi}`,
		`-DANDROID_PLATFORM=android-${CONFIG.minApi}`,
		"-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON",
		"-DCMAKE_BUILD_TYPE=Release",
		"-DCMAKE_SHARED_LINKER_FLAGS=-Wl,-z,max-page-size=16384",
	]
	if (ninja) {
		configureArgs.push("-G", "Ninja", `-DCMAKE_MAKE_PROGRAM=${ninja}`)
	}
	run(cmake, configureArgs)
	run(cmake, ["--build", BUILD_DIR, "--config", "Release"])

	ensureRepoAtCommit(LTW_DIR, CONFIG.ltw.repository, CONFIG.ltw.commit, "settings.gradle")
	const ltwCmakeRoot = path.join(LTW_DIR, "ltw", "src", "main", "tinywrapper")
	const ltwNdkDir = resolveNdkByVersionOrDefault("28.2.13676358")
	const ltwToolchainFile = path.join(ltwNdkDir, "build", "cmake", "android.toolchain.cmake")
	const ltwConfigureArgs = [
		"-S",
		ltwCmakeRoot,
		"-B",
		LTW_BUILD_DIR,
		`-DCMAKE_TOOLCHAIN_FILE=${ltwToolchainFile}`,
		`-DANDROID_ABI=${CONFIG.abi}`,
		`-DANDROID_PLATFORM=android-${CONFIG.minApi}`,
		"-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON",
		"-DCMAKE_BUILD_TYPE=Release",
		"-DCMAKE_SHARED_LINKER_FLAGS=-Wl,-z,max-page-size=16384",
	]
	if (ninja) {
		ltwConfigureArgs.push("-G", "Ninja", `-DCMAKE_MAKE_PROGRAM=${ninja}`)
	}
	run(cmake, ltwConfigureArgs)
	run(cmake, ["--build", LTW_BUILD_DIR, "--config", "Release"])

	fs.mkdirSync(JNI_LIBS_DIR, { recursive: true })
	for (const libName of STAGED_LIBRARIES) {
		const built = findBuiltLibrary(BUILD_DIR, libName)
		if (!built) {
			throw new Error(`Expected native library ${libName} was not produced in ${BUILD_DIR}.`)
		}
		const destination = path.join(JNI_LIBS_DIR, libName)
		fs.copyFileSync(built, destination)
		if (fs.existsSync(readelf)) {
			verifyPageAlignment(readelf, destination, CONFIG.pageSize)
		}
		console.log(`Staged ${libName} (16 KB aligned)`)
	}

	const prebuiltDir = path.join(MOJO_DIR, "app_mojo", "src", "main", "jniLibs", CONFIG.abi)
	for (const libName of PREBUILT_MOJO_LIBRARIES) {
		const source = path.join(prebuiltDir, libName)
		if (!fs.existsSync(source)) {
			throw new Error(`Expected prebuilt native library ${source} was not found.`)
		}
		const destination = path.join(JNI_LIBS_DIR, libName)
		fs.copyFileSync(source, destination)
		if (fs.existsSync(readelf)) {
			verifyPageAlignment(readelf, destination, CONFIG.pageSize)
		}
		console.log(`Staged ${libName} (prebuilt, 16 KB aligned)`)
	}

	const mojoLibsDir = path.join(MOJO_DIR, "app_mojo", "libs")
	for (const spec of PREBUILT_MOJO_AAR_LIBRARIES) {
		const aarPath = path.join(mojoLibsDir, spec.aar)
		if (!fs.existsSync(aarPath)) {
			throw new Error(`Expected MojoLauncher AAR ${aarPath} was not found.`)
		}
		const destination = path.join(JNI_LIBS_DIR, spec.outName)
		extractAarEntry(aarPath, spec.entry, destination)
		if (fs.existsSync(readelf)) {
			verifyPageAlignment(readelf, destination, CONFIG.pageSize)
		}
		console.log(`Staged ${spec.outName} (from ${spec.aar}, 16 KB aligned)`)
	}

	const ltwBuilt = findBuiltLibrary(LTW_BUILD_DIR, "libltw.so")
	if (!ltwBuilt) {
		throw new Error(`Expected native library libltw.so was not produced in ${LTW_BUILD_DIR}.`)
	}
	const ltwDestination = path.join(JNI_LIBS_DIR, "libltw.so")
	fs.copyFileSync(ltwBuilt, ltwDestination)
	if (fs.existsSync(readelf)) {
		verifyPageAlignment(readelf, ltwDestination, CONFIG.pageSize)
	}
	console.log("Staged libltw.so (16 KB aligned)")

	const javaBindingSources = [
		path.join(jniRoot, "mojoexec", "jni_bindings", "src", "main", "java"),
		path.join(jniRoot, "glfw", "jni_bindings", "src", "main", "java"),
		path.join(jniRoot, "sdl", "jni_bindings", "src", "main", "java"),
		BRIDGE_JAVA_SRC,
	]
	for (const srcDir of javaBindingSources) {
		copyJavaTree(srcDir, JAVA_DIR)
		console.log(`Copied Java bindings from ${path.relative(ROOT_DIR, srcDir)}`)
	}

	fs.mkdirSync(ASSETS_DIR, { recursive: true })
	const licensesSrc = path.join(MOJO_DIR, "app_mojo", "src", "main", "assets", "licenses")
	const licensesDest = path.join(ASSETS_DIR, "java-runtime-licenses")
	if (fs.existsSync(licensesSrc)) {
		fs.mkdirSync(licensesDest, { recursive: true })
		fs.cpSync(licensesSrc, licensesDest, { recursive: true })
	}
	fs.copyFileSync(path.join(MOJO_DIR, "LICENSE"), path.join(ASSETS_DIR, "MojoLauncher-LICENSE.txt"))
	const ltwLicense = path.join(LTW_DIR, "LICENSE")
	if (fs.existsSync(ltwLicense)) {
		fs.copyFileSync(ltwLicense, path.join(ASSETS_DIR, "LTW-LICENSE.txt"))
	}
	console.log("MojoLauncher Java Android bridge staged successfully.")
}

try {
	main()
} catch (error) {
	console.error(
		"Java Android preparation failed:",
		error instanceof Error ? error.message : String(error),
	)
	process.exitCode = 1
}
