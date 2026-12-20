import { isTauri } from "@tauri-apps/api/core"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { createTauRPCProxy } from "@/bindings"
import { isAndroidApp } from "@/shared/lib/platform"

let lastAppliedWindowBackground: string | null = null

export const isTauriRuntime = (): boolean => {
	return isTauri()
}

export const shouldShowWindowOnStartup = async (): Promise<boolean> => {
	if (!isTauri()) {
		return true
	}
	try {
		return await createTauRPCProxy().app.should_show_window_on_startup()
	} catch (error: unknown) {
		console.error("[Ingot] Failed to check startup window visibility:", error)
		return true
	}
}

export const showAndFocusMainWindow = async (): Promise<void> => {
	if (!isTauri()) {
		return
	}
	const appWindow = getCurrentWindow()
	await appWindow.show()
	await appWindow.setFocus()
}

export const minimizeMainWindow = async (): Promise<void> => {
	if (!isTauri()) {
		return
	}
	await getCurrentWindow().minimize()
}

export const toggleMaximizeMainWindow = async (): Promise<void> => {
	if (!isTauri()) {
		return
	}
	await getCurrentWindow().toggleMaximize()
}

export const closeMainWindow = async (): Promise<void> => {
	if (!isTauri()) {
		return
	}
	await getCurrentWindow().close()
}

export const queryMainWindowMaximized = async (): Promise<boolean> => {
	if (!isTauri()) {
		return false
	}
	return await getCurrentWindow().isMaximized()
}

export const setMainWindowBackgroundColor = async (color: string): Promise<void> => {
	if (!isTauri() || isAndroidApp()) {
		return
	}
	const normalized = color.trim()
	if (normalized.length === 0 || normalized === lastAppliedWindowBackground) {
		return
	}
	lastAppliedWindowBackground = normalized
	const results = await Promise.allSettled([
		getCurrentWindow().setBackgroundColor(normalized),
		getCurrentWebview().setBackgroundColor(normalized),
	])
	for (const result of results) {
		if (result.status === "rejected") {
			console.error("[Ingot] Failed to sync window background color:", result.reason)
		}
	}
}
