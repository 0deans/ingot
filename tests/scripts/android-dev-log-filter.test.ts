import { describe, expect, it } from "vitest"
import { shouldSuppressAndroidLogLine } from "../../scripts/android-dev.mjs"

describe("shouldSuppressAndroidLogLine", () => {
	it("suppresses verbose/debug/info Android framework touch spam", () => {
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:30:00.123 12345 12345 I ViewRootImpl@a1b2[MainActivity]: ViewPostIme pointer 0",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine("I/VRI[MainActivity]@a1b2(12345): ViewPostIme pointer 1"),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"\x1b[32mD/VRI[JavaGameActivity]@c3d4(12345): call setFrameRateCategory for touch hint\x1b[0m",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:30:00.456 12345 12345 D InputEventReceiver: deliverInputEvent MotionEvent",
			),
		).toBe(true)
	})

	it("suppresses known harmless Android, WebView, and GMS spam", () => {
		expect(
			shouldSuppressAndroidLogLine(
				'12-20 19:37:14.195 14001 14001 E BufferQueueProducer: Unable to open libpenguin.so: dlopen failed: library "libpenguin.so" not found.',
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				'12-20 19:37:14.195 14001 14001 E me.odean.ingot: Unable to open libpenguin.so: dlopen failed: library "libpenguin.so" not found.',
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:37:14.195 14001 14001 I Surface : Creating surface for consumer unnamed-14001-0 with slotExpansion=1 for 64 slots",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:37:14.195 14001 14001 I BufferQueueProducer: [](id:36b100000000,api:0,p:-2046371536,c:14001) setDequeueTimeout:2077252342",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:37:32.360 14001 14001 I View    : setRequestedFrameRate frameRate=-4.0, this=me.odean.ingot.RustWebView{5e3e37e}",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:37:32.365 14001 16056 I me.odean.ingot: hiddenapi: Accessing hidden method Ldalvik/system/VMStack;->getStackClass2()Ljava/lang/Class;",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:37:32.367 14001 16056 E FilePhenotypeFlags: Config package com.google.android.gms.clearcut_client#me.odean.ingot cannot use FILE backing without declarative registration.",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:46:25.370 19882 20032 I AdrenoVK-0: Shader compilation failed for shaderType: 0",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:46:22.608 19882 19882 I InsetsController: setRequestedVisibleTypes: visible=false",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:46:22.690 19882 19930 I RustStdoutStderr: [1220/194622.686824:INFO:android_webview/browser/variations/variations_seed_loader.cc:63] Failed to open file for reading.",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:46:22.570 19882 19930 E Adreno-AppProfiles: QSPM AIDL service doesn't exist",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:46:22.787 19882 19997 W cr_media: BLUETOOTH_CONNECT permission is missing.",
			),
		).toBe(true)
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:46:24.946 19882 19882 I Tauri/Console: File: http://tauri.localhost/@vite/client - Line 962 - Msg: [vite] Direct websocket connection fallback.",
			),
		).toBe(true)
	})

	it("preserves warnings, errors, fatals, and app logs", () => {
		expect(
			shouldSuppressAndroidLogLine(
				"12-20 19:30:00.123 12345 12345 W ViewRootImpl@a1b2[MainActivity]: ViewPostIme pointer 0",
			),
		).toBe(false)
		expect(
			shouldSuppressAndroidLogLine("E/VRI[MainActivity]@a1b2(12345): ViewPostIme pointer 0"),
		).toBe(false)
		expect(
			shouldSuppressAndroidLogLine("I/IngotJavaGame(12345): [Ingot] Starting JVM with Java 25"),
		).toBe(false)
		expect(
			shouldSuppressAndroidLogLine("I/RustStdoutStderr(12345): ViewPostIme debug note from app"),
		).toBe(false)
		expect(shouldSuppressAndroidLogLine("E/AndroidRuntime(12345): FATAL EXCEPTION: main")).toBe(
			false,
		)
		expect(
			shouldSuppressAndroidLogLine(
				'12-20 19:40:21.000 14001 14001 E me.odean.ingot: dlopen failed: library "libjvm.so" not found.',
			),
		).toBe(false)
	})
})
