import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	MAX_PAIRING_INVITATION_LENGTH,
	scanPairingQrCode,
	validatePairingInvitationInput,
} from "@/features/settings/lib/qrScanner"
import { isPairingQrScannerAvailable } from "@/shared/lib/platform"

const require = createRequire(import.meta.url)

interface PrepareAndroidModule {
	CODE_SCANNER_ARTIFACT: string
	CODE_SCANNER_VERSION: string
	patchManifestContent: (manifest: string) => { content: string; changed: boolean }
	patchAppBuildGradleContent: (
		content: string,
		isKotlinDsl: boolean,
	) => { content: string; changed: boolean }
	prepareAndroidProject: (rootDir: string) => void
}

const isPrepareAndroidModule = (value: unknown): value is PrepareAndroidModule => {
	if (typeof value !== "object" || value === null) {
		return false
	}
	return (
		"CODE_SCANNER_ARTIFACT" in value &&
		typeof value.CODE_SCANNER_ARTIFACT === "string" &&
		"CODE_SCANNER_VERSION" in value &&
		typeof value.CODE_SCANNER_VERSION === "string" &&
		"patchManifestContent" in value &&
		typeof value.patchManifestContent === "function" &&
		"patchAppBuildGradleContent" in value &&
		typeof value.patchAppBuildGradleContent === "function" &&
		"prepareAndroidProject" in value &&
		typeof value.prepareAndroidProject === "function"
	)
}

const loadPrepareAndroidModule = (): PrepareAndroidModule => {
	const loaded: unknown = require("../../../scripts/prepare-android.cjs")
	if (!isPrepareAndroidModule(loaded)) {
		throw new Error("Unexpected prepare-android.cjs exports")
	}
	return loaded
}

afterEach(() => {
	vi.unstubAllGlobals()
	if (typeof window !== "undefined") {
		delete window.__INGOT_ON_QR_SCAN_RESULT__
	}
	vi.restoreAllMocks()
})

describe("validatePairingInvitationInput", () => {
	it("accepts valid ingot-pair payloads and trims surrounding whitespace", () => {
		const valid = `  ingot-pair:v1;id=${"11".repeat(16)};secret=${"22".repeat(32)};peer=${"aa".repeat(32)}  `
		expect(validatePairingInvitationInput(valid)).toEqual({
			valid: true,
			payload: valid.trim(),
		})
	})

	it("rejects empty, oversized, URL, control-character, whitespace, and non-ingot-pair payloads", () => {
		expect(validatePairingInvitationInput("   ")).toEqual({ valid: false, reason: "empty" })
		expect(
			validatePairingInvitationInput(`ingot-pair:v1;${"a".repeat(MAX_PAIRING_INVITATION_LENGTH)}`),
		).toEqual({
			valid: false,
			reason: "tooLong",
		})
		expect(validatePairingInvitationInput("ingot-pair:v1;id=1\nsecret=2")).toEqual({
			valid: false,
			reason: "disallowedChars",
		})
		expect(validatePairingInvitationInput("ingot-pair:v1;id=1 secret=2")).toEqual({
			valid: false,
			reason: "disallowedChars",
		})
		expect(validatePairingInvitationInput("ingot-pair:v1;id=1;relay=https://evil.example")).toEqual(
			{
				valid: false,
				reason: "disallowedUrl",
			},
		)
		expect(validatePairingInvitationInput("https://evil.example")).toEqual({
			valid: false,
			reason: "disallowedUrl",
		})
		expect(validatePairingInvitationInput("javascript:alert(1)")).toEqual({
			valid: false,
			reason: "invalidScheme",
		})
		expect(validatePairingInvitationInput("not-an-invite")).toEqual({
			valid: false,
			reason: "invalidScheme",
		})
	})
})

describe("scanPairingQrCode", () => {
	it("reports unavailable when the Android scanner bridge is absent", async () => {
		expect(isPairingQrScannerAvailable()).toBe(false)
		await expect(scanPairingQrCode()).resolves.toEqual({
			kind: "unavailable",
			reason: "QR scanner is unavailable on this device.",
		})
	})

	it("returns scanned payload, ignores duplicate callbacks, and cleans up global listener", async () => {
		const startedIds: string[] = []
		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			hasQrScanner: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				startedIds.push(requestId)
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "scanned",
					payload: "ingot-pair:v1;id=11;secret=22;peer=aa",
				})
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "scanned",
					payload: "ingot-pair:v1;id=duplicate",
				})
			},
		})

		expect(isPairingQrScannerAvailable()).toBe(true)
		const result = await scanPairingQrCode()
		expect(result).toEqual({
			kind: "scanned",
			payload: "ingot-pair:v1;id=11;secret=22;peer=aa",
		})
		expect(startedIds).toHaveLength(1)
		expect(window.__INGOT_ON_QR_SCAN_RESULT__).toBeUndefined()
	})

	it("ignores stale callbacks and cancels cleanly when AbortSignal fires", async () => {
		const cancelledIds: string[] = []
		let activeRequestId = ""
		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				activeRequestId = requestId
			},
			cancelPairingQrScan: (requestId: string) => {
				cancelledIds.push(requestId)
			},
		})

		const controller = new AbortController()
		const pending = scanPairingQrCode({ signal: controller.signal })
		expect(activeRequestId).not.toBe("")

		controller.abort()
		await expect(pending).resolves.toEqual({ kind: "cancelled" })
		expect(cancelledIds).toEqual([activeRequestId])
		expect(window.__INGOT_ON_QR_SCAN_RESULT__).toBeUndefined()

		// Late callback after cancellation must be a safe no-op
		window.__INGOT_ON_QR_SCAN_RESULT__?.({
			requestId: activeRequestId,
			kind: "scanned",
			payload: "ingot-pair:v1;id=late",
		})
	})

	it("maps unavailable, cancelled, and bridge errors cleanly", async () => {
		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "unavailable",
					reason: "Google Play Services scanner is unavailable.",
				})
			},
		})
		await expect(scanPairingQrCode()).resolves.toEqual({
			kind: "unavailable",
			reason: "Google Play Services scanner is unavailable.",
		})

		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			scanPairingQrCode: () => {
				throw new Error("Bridge exploded")
			},
		})
		await expect(scanPairingQrCode()).resolves.toEqual({
			kind: "failed",
			reason: "Bridge exploded",
		})
	})
})

describe("prepare-android.cjs idempotent patching", () => {
	it("injects play-services-code-scanner and barcode_ui metadata idempotently on clean and existing projects", () => {
		const mod = loadPrepareAndroidModule()
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ingot-b6-android-"))

		try {
			const androidSrcDir = path.join(tmpRoot, "src-tauri", "android")
			const genAppDir = path.join(tmpRoot, "src-tauri", "gen", "android", "app")
			const genMainDir = path.join(genAppDir, "src", "main")
			fs.mkdirSync(androidSrcDir, { recursive: true })
			fs.mkdirSync(genMainDir, { recursive: true })

			fs.writeFileSync(
				path.join(androidSrcDir, "MainActivity.kt"),
				"class MainActivity {}\n",
				"utf8",
			)
			fs.writeFileSync(
				path.join(androidSrcDir, "ServerHostService.kt"),
				"class ServerHostService {}\n",
				"utf8",
			)
			fs.writeFileSync(
				path.join(androidSrcDir, "RemoteIdentityKeystore.kt"),
				"object RemoteIdentityKeystore {}\n",
				"utf8",
			)
			fs.writeFileSync(
				path.join(genMainDir, "AndroidManifest.xml"),
				[
					'<?xml version="1.0" encoding="utf-8"?>',
					'<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
					"    <application>",
					'        <activity android:name=".MainActivity" />',
					"    </application>",
					"</manifest>",
					"",
				].join("\n"),
				"utf8",
			)
			fs.writeFileSync(
				path.join(genAppDir, "build.gradle.kts"),
				[
					"dependencies {",
					'    implementation("androidx.appcompat:appcompat:1.7.1")',
					"}",
					"",
				].join("\n"),
				"utf8",
			)

			mod.prepareAndroidProject(tmpRoot)
			const firstGradle = fs.readFileSync(path.join(genAppDir, "build.gradle.kts"), "utf8")
			const firstManifest = fs.readFileSync(path.join(genMainDir, "AndroidManifest.xml"), "utf8")
			const copiedKeystorePath = path.join(
				genMainDir,
				"java",
				"me",
				"odean",
				"ingot",
				"RemoteIdentityKeystore.kt",
			)

			expect(firstGradle).toContain(`${mod.CODE_SCANNER_ARTIFACT}:${mod.CODE_SCANNER_VERSION}`)
			expect(firstManifest).toContain('android:name="com.google.mlkit.vision.DEPENDENCIES"')
			expect(firstManifest).toContain('android:value="barcode_ui"')
			expect(firstManifest).toContain(
				'<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />',
			)
			expect(firstManifest).not.toContain("android.permission.CAMERA")
			expect(/[ \t]+$/m.test(firstManifest)).toBe(false)
			expect(
				fs.existsSync(path.join(genMainDir, "java", "me", "odean", "ingot", "MainActivity.kt")),
			).toBe(true)
			expect(fs.existsSync(copiedKeystorePath)).toBe(true)
			const firstKeystore = fs.readFileSync(copiedKeystorePath, "utf8")

			// Run a second time on already-prepared tree
			mod.prepareAndroidProject(tmpRoot)
			const secondGradle = fs.readFileSync(path.join(genAppDir, "build.gradle.kts"), "utf8")
			const secondManifest = fs.readFileSync(path.join(genMainDir, "AndroidManifest.xml"), "utf8")
			const secondKeystore = fs.readFileSync(copiedKeystorePath, "utf8")

			expect(secondGradle).toBe(firstGradle)
			expect(secondManifest).toBe(firstManifest)
			expect(secondKeystore).toBe(firstKeystore)
			expect(/[ \t]+$/m.test(secondManifest)).toBe(false)

			// Verify CRLF manifests preserve line endings and emit zero trailing whitespace
			const crlfManifest = [
				'<?xml version="1.0" encoding="utf-8"?>',
				'<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
				"    <application>",
				'        <activity android:name=".MainActivity" />',
				"    </application>",
				"</manifest>",
				"",
			].join("\r\n")
			const crlfPatched = mod.patchManifestContent(crlfManifest)
			expect(crlfPatched.changed).toBe(true)
			expect(crlfPatched.content).toContain("\r\n")
			expect(crlfPatched.content).not.toMatch(/(?<!\r)\n/)
			expect(/[ \t]+\r?$/m.test(crlfPatched.content)).toBe(false)

			// Verify Groovy build.gradle fallback helper too
			const groovyFirst = mod.patchAppBuildGradleContent(
				"dependencies {\n    implementation 'a:b:1'\n}\n",
				false,
			)
			expect(groovyFirst.changed).toBe(true)
			expect(groovyFirst.content).toContain(
				`implementation '${mod.CODE_SCANNER_ARTIFACT}:${mod.CODE_SCANNER_VERSION}'`,
			)
			const groovySecond = mod.patchAppBuildGradleContent(groovyFirst.content, false)
			expect(groovySecond.changed).toBe(false)
			expect(groovySecond.content).toBe(groovyFirst.content)
		} finally {
			fs.rmSync(tmpRoot, { recursive: true, force: true })
		}
	})
})
