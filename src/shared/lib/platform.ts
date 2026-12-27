import { i18n } from "@/shared/i18n/i18n"

export interface AndroidPickedFile {
	path: string
	name: string
	size: number
}

export interface IngotHostBridge {
	isAndroidApp: () => boolean
	hasQrScanner?: () => boolean
	scanPairingQrCode?: (requestId: string) => void
	cancelPairingQrScan?: (requestId: string) => void
	pickFile?: (requestId: string, mimeTypesCsv: string, allowedExtensionsCsv: string) => void
	cancelFilePick?: (requestId: string) => void
	start?: (title: string, detail: string) => void
	stop?: () => void
	syncForegroundServiceDemand?: (shouldRun: boolean, title: string, detail: string) => void
	syncLanDiscoveryDemand?: (active: boolean) => boolean
	isHostServiceRunning?: () => boolean
	canEnableIdleHosting?: () => boolean
	shareFile?: (path: string, mimeType: string, title: string) => void
	shareText?: (title: string, text: string) => void
}

declare global {
	interface Window {
		IngotHost?: IngotHostBridge
		__INGOT_ON_QR_SCAN_RESULT__?: (result: unknown) => void
		__INGOT_ON_FILE_PICK_RESULT__?: (result: unknown) => void
		__INGOT_ON_HOST_SERVICE_STOPPED__?: (event: unknown) => void
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null
}

let activeFilePickCounter = 0

export const isAndroidFilePickerAvailable = (): boolean => {
	if (!isAndroidApp()) {
		return false
	}
	return typeof window.IngotHost?.pickFile === "function"
}

export const pickAndroidFile = (options: {
	mimeTypes: readonly string[]
	extensions: readonly string[]
}): Promise<AndroidPickedFile | null> => {
	return new Promise((resolve, reject) => {
		const host = window.IngotHost
		if (!isAndroidApp() || typeof host?.pickFile !== "function") {
			reject(new Error(i18n.t("errors.androidFilePickerUnavailable")))
			return
		}
		activeFilePickCounter += 1
		const requestId = `pick-${Date.now()}-${activeFilePickCounter}`
		const previousHandler = window.__INGOT_ON_FILE_PICK_RESULT__

		const restore = () => {
			if (window.__INGOT_ON_FILE_PICK_RESULT__ === handleResult) {
				window.__INGOT_ON_FILE_PICK_RESULT__ = previousHandler
			}
		}

		const handleResult = (raw: unknown) => {
			if (!isRecord(raw) || raw.requestId !== requestId) {
				previousHandler?.(raw)
				return
			}
			restore()
			if (raw.kind === "cancelled") {
				resolve(null)
				return
			}
			if (
				raw.kind === "picked" &&
				typeof raw.path === "string" &&
				typeof raw.name === "string" &&
				typeof raw.size === "number"
			) {
				resolve({ path: raw.path, name: raw.name, size: raw.size })
				return
			}
			const reason =
				typeof raw.reason === "string" && raw.reason.trim().length > 0
					? raw.reason
					: i18n.t("errors.androidFilePickerFailed")
			reject(new Error(reason))
		}

		window.__INGOT_ON_FILE_PICK_RESULT__ = handleResult
		try {
			host.pickFile(requestId, options.mimeTypes.join(","), options.extensions.join(","))
		} catch (error) {
			restore()
			reject(error instanceof Error ? error : new Error(String(error)))
		}
	})
}

export const isAndroidApp = (): boolean => {
	return typeof window !== "undefined" && window.IngotHost?.isAndroidApp() === true
}

export const isPairingQrScannerAvailable = (): boolean => {
	if (!isAndroidApp()) {
		return false
	}
	const host = window.IngotHost
	if (!host || typeof host.scanPairingQrCode !== "function") {
		return false
	}
	if (typeof host.hasQrScanner === "function") {
		return host.hasQrScanner() === true
	}
	return true
}

export const isHostServiceBridgeAvailable = (): boolean => {
	if (!isAndroidApp()) {
		return false
	}
	const host = window.IngotHost
	if (!host) {
		return false
	}
	return (
		typeof host.syncForegroundServiceDemand === "function" ||
		(typeof host.start === "function" && typeof host.stop === "function")
	)
}
