export interface IngotHostBridge {
	isAndroidApp: () => boolean
	hasQrScanner?: () => boolean
	scanPairingQrCode?: (requestId: string) => void
	cancelPairingQrScan?: (requestId: string) => void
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
		__INGOT_ON_HOST_SERVICE_STOPPED__?: (event: unknown) => void
	}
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
