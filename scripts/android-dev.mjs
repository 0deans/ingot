import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const ROOT_DIR = path.resolve(path.dirname(SCRIPT_PATH), "..")
const TAURI_CLI = path.join(ROOT_DIR, "node_modules", "@tauri-apps", "cli", "tauri.js")

// Strip ANSI escapes before checking log level/content so colored logcat lines match cleanly.
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "g")

// Match Android logcat severity tags in brief (`I/Tag`), threadtime (` I Tag`), or prefixed (`INFO Tag`) formats.
const ERROR_OR_WARN_PATTERN = /(?:^|\s|\()(?:\[?(?:W|E|F|WARN|ERROR|FATAL)\]?(?:\s+|\/))/i
const VERBOSE_INFO_TAG_PATTERN =
	/(?:^|\s)(?:[VDI]\/|[VDI]\s+|\((?:V|D|I)\)\s+|(?:VERBOSE|DEBUG|INFO)\s+)(?:ViewRootImpl|VRI\[|InputTransport|InputEventReceiver|InputConsumer|GestureDetector|SecInput|MotionEvent)/i

const TOUCH_NOISE_PATTERNS = [
	/ViewPostIme\s+(?:pointer|key)\b/i,
	/call setFrameRateCategory for touch hint/i,
	/onTouchEvent\b/i,
	/deliverInputEvent\b/i,
	/enqueueInputEvent\b/i,
	/sendTouchHint\b/i,
]

const KNOWN_SYSTEM_SPAM_PATTERNS = [
	/\b(?:BufferQueueProducer|me\.odean\.ingot)\s*:\s*Unable to open libpenguin\.so:/i,
	/\bSurface\s*:\s*Creating surface for consumer\b/i,
	/\bBufferQueueProducer\s*:.*setDequeueTimeout:/i,
	/\bView\s*:\s*setRequestedFrameRate frameRate=.*RustWebView/i,
	/\bme\.odean\.ingot\s*:\s*(?:hiddenapi:\s*Accessing hidden|Late-enabling|Using generational|Compiler allocated|Loading \/data\/app\/)/i,
	/\bFilePhenotypeFlags\s*:\s*Config package com\.google\.android\.gms\.clearcut_client#me\.odean\.ingot cannot use FILE backing\b/i,
	/\bAdreno-AppProfiles\s*:\s*QSPM AIDL service doesn't exist/i,
	/\bRustStdoutStderr\s*:\s*\[\d+\/\d+\.\d+:INFO:android_webview\/browser\/variations\/variations_seed_loader\.cc:/i,
	/\bTauri\/Console\s*:.*(?:\[vite\] Direct websocket connection fallback|Download the React DevTools)/i,
]

const NOISY_INFO_TAGS = new Set([
	"libprocessgroup",
	"Zygote",
	"DisplayManager",
	"AdrenoVK-0",
	"AdrenoGLES-0",
	"Adreno-UNKNOWN",
	"AdrenoUtils",
	"DecorView",
	"SnapAlloc",
	"ViewRootImpl",
	"InsetsController",
	"InsetsSourceConsumer",
	"IDS_TAG",
	"BLASTBufferQueue",
	"BLASTBufferQueue_Java",
	"SurfaceComposerClient",
	"WebViewFactory",
	"chromium",
	"CameraManager",
	"CameraManagerGlobal",
	"HWUI",
	"ImeFocusController",
	"ImeTracker",
	"InputMethodManager",
	"InteractionJankMonitor",
	"AudioCapabilities",
	"VideoCapabilities",
])

const NOISY_INFO_PREFIX_PATTERN = /^(?:VRI\[|cr_)/
const LOGCAT_TAG_PATTERN = /(?:^|\s)([VDIW])\s+([^\s:]+)\s*:/i
const BRIEF_LOGCAT_TAG_PATTERN = /(?:^|\s)([VDIW])\/([^\s(]+)\(/i

const isNoisyInfoTag = (line) => {
	const match = line.match(LOGCAT_TAG_PATTERN) ?? line.match(BRIEF_LOGCAT_TAG_PATTERN)
	if (!match) {
		return false
	}
	const level = match[1].toUpperCase()
	const tag = match[2]
	if (level === "W") {
		return (
			tag === "InteractionJankMonitor" ||
			tag === "AudioCapabilities" ||
			tag === "VideoCapabilities" ||
			tag === "cr_media" ||
			tag === "cr_VAUtil"
		)
	}
	return NOISY_INFO_TAGS.has(tag) || NOISY_INFO_PREFIX_PATTERN.test(tag)
}

export const shouldSuppressAndroidLogLine = (rawLine) => {
	const line = rawLine.replace(ANSI_PATTERN, "")
	if (
		KNOWN_SYSTEM_SPAM_PATTERNS.some((pattern) => {
			return pattern.test(line)
		})
	) {
		return true
	}
	if (isNoisyInfoTag(line)) {
		return true
	}
	if (ERROR_OR_WARN_PATTERN.test(line)) {
		return false
	}
	if (!VERBOSE_INFO_TAG_PATTERN.test(line)) {
		return false
	}
	return TOUCH_NOISE_PATTERNS.some((pattern) => {
		return pattern.test(line)
	})
}

const createLineFilterStream = (targetStream) => {
	let remainder = ""
	return {
		write: (chunk) => {
			remainder += chunk.toString("utf8")
			const lines = remainder.split(/\r?\n/)
			remainder = lines.pop() ?? ""
			for (const line of lines) {
				if (!shouldSuppressAndroidLogLine(line)) {
					targetStream.write(`${line}\n`)
				}
			}
		},
		flush: () => {
			if (remainder.length > 0 && !shouldSuppressAndroidLogLine(remainder)) {
				targetStream.write(remainder)
			}
			remainder = ""
		},
	}
}

const main = () => {
	const args = process.argv.slice(2)
	const child = spawn(process.execPath, [TAURI_CLI, "android", "dev", ...args], {
		cwd: ROOT_DIR,
		stdio: ["inherit", "pipe", "pipe"],
		env: {
			...process.env,
			FORCE_COLOR: process.env.FORCE_COLOR ?? "1",
			CARGO_TERM_COLOR: process.env.CARGO_TERM_COLOR ?? "always",
		},
	})

	const stdoutFilter = createLineFilterStream(process.stdout)
	const stderrFilter = createLineFilterStream(process.stderr)

	child.stdout.on("data", stdoutFilter.write)
	child.stderr.on("data", stderrFilter.write)

	const forwardSignal = (signal) => {
		if (!child.killed) {
			child.kill(signal)
		}
	}
	process.on("SIGINT", () => {
		forwardSignal("SIGINT")
	})
	process.on("SIGTERM", () => {
		forwardSignal("SIGTERM")
	})

	child.on("close", (code, signal) => {
		stdoutFilter.flush()
		stderrFilter.flush()
		if (signal) {
			process.exitCode = 1
			return
		}
		process.exitCode = code ?? 1
	})
}

if (path.resolve(process.argv[1] ?? "") === SCRIPT_PATH) {
	main()
}
