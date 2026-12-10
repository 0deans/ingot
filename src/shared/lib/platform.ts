declare global {
	interface Window {
		IngotHost?: {
			isAndroidApp: () => boolean
		}
	}
}

export const isAndroidApp = (): boolean => {
	return typeof window !== "undefined" && window.IngotHost?.isAndroidApp() === true
}
