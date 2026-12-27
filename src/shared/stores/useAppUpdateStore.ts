import { Channel, invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { formatPercent } from "@/shared/i18n/formatters"
import { i18n } from "@/shared/i18n/i18n"
import { isAndroidApp } from "@/shared/lib/platform"
import { isTauriRuntime } from "@/shared/lib/tauriCommands"

export interface AppUpdateInfo {
	version: string
	notes: string
	changelogUrl?: string
	rid?: number
}

export type UpdateCheckStatus = "idle" | "checking" | "upToDate" | "available" | "error"

interface UpdaterMetadata {
	rid: number
	currentVersion: string
	version: string
	date: string | null
	body: string | null
}

type UpdaterDownloadEvent =
	| { event: "Started"; data: { contentLength: number | null } }
	| { event: "Progress"; data: { chunkLength: number } }
	| { event: "Finished" }

let checkGeneration = 0
let activeInstallToken = 0

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null
}

const readNumericRid = (value: unknown): number | undefined => {
	if (!isRecord(value)) {
		return undefined
	}
	if (typeof value.rid === "number" && Number.isFinite(value.rid)) {
		return value.rid
	}
	return undefined
}

const parseUpdaterMetadata = (value: unknown): UpdaterMetadata | null => {
	if (!isRecord(value)) {
		return null
	}
	if (typeof value.rid !== "number" || !Number.isFinite(value.rid)) {
		return null
	}
	if (typeof value.version !== "string" || value.version.trim().length === 0) {
		return null
	}
	const currentVersion =
		typeof value.currentVersion === "string" ? value.currentVersion : getCurrentAppVersion()
	const date = typeof value.date === "string" ? value.date : null
	const body = typeof value.body === "string" ? value.body : null
	return {
		rid: value.rid,
		currentVersion,
		version: value.version,
		date,
		body,
	}
}

const formatUpdaterError = (error: unknown): string => {
	if (error instanceof Error && error.message.trim().length > 0) {
		return error.message
	}
	if (typeof error === "string" && error.trim().length > 0) {
		return error
	}
	return i18n.t("errors.updater.checkFailed")
}

const buildChangelogUrl = (version: string): string => {
	const normalized = version.startsWith("v") ? version : `v${version}`
	return `https://github.com/0deans/ingot/releases/tag/${encodeURIComponent(normalized)}`
}

const isWindowsDesktop = (): boolean => {
	return typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent)
}

const closeUpdateResource = async (rid: number | undefined): Promise<void> => {
	if (rid === undefined) {
		return
	}
	try {
		await invoke("plugin:resources|close", { rid })
	} catch {
		// Resource may already be released by Tauri after installation or reload.
	}
}

export const getCurrentAppVersion = (): string => {
	if (typeof APP_VERSION === "string" && APP_VERSION.length > 0) {
		return APP_VERSION
	}
	return "0.0.0"
}

export const formatUpdateInstallLabel = (
	isInstalling: boolean,
	downloadProgress: number | null,
	installingText: string,
	idleText: string,
	locale?: string,
): string => {
	if (isInstalling && downloadProgress !== null) {
		const percent = formatPercent(downloadProgress / 100, locale, { maximumFractionDigits: 0 })
		return i18n.t("common.labelWithPercent", { label: installingText, percent })
	}
	if (isInstalling) {
		return installingText
	}
	return idleText
}

interface CheckForUpdatesOptions {
	silent?: boolean
}

interface AppUpdateStoreState {
	availableUpdate: AppUpdateInfo | null
	dismissed: boolean
	isInstalling: boolean
	downloadProgress: number | null
	checkStatus: UpdateCheckStatus
	lastCheckedAt: number | null
	errorMessage: string | null
	installError: string | null
	setAvailableUpdate: (update: AppUpdateInfo | null) => void
	dismissUpdate: () => void
	simulateMockUpdate: () => void
	clearUpdate: () => void
	checkForUpdates: (options?: CheckForUpdatesOptions) => Promise<void>
	startInstall: () => void
}

export const useAppUpdateStore = create<AppUpdateStoreState>((set, get) => {
	return {
		availableUpdate: null,
		dismissed: false,
		isInstalling: false,
		downloadProgress: null,
		checkStatus: "idle",
		lastCheckedAt: null,
		errorMessage: null,
		installError: null,

		setAvailableUpdate: (update) => {
			checkGeneration += 1
			activeInstallToken += 1
			const previousRid = get().availableUpdate?.rid
			if (previousRid !== undefined && previousRid !== update?.rid) {
				void closeUpdateResource(previousRid)
			}
			set({
				availableUpdate: update,
				dismissed: false,
				isInstalling: false,
				downloadProgress: null,
				installError: null,
				checkStatus: update ? "available" : "idle",
			})
		},

		dismissUpdate: () => {
			set({ dismissed: true })
		},

		simulateMockUpdate: () => {
			checkGeneration += 1
			activeInstallToken += 1
			void closeUpdateResource(get().availableUpdate?.rid)
			set({
				availableUpdate: {
					version: "0.5.18",
					notes: i18n.t("errors.updater.mockNotes"),
					changelogUrl: "https://github.com/0deans/ingot/releases",
				},
				dismissed: false,
				isInstalling: false,
				downloadProgress: null,
				installError: null,
				checkStatus: "available",
			})
		},

		clearUpdate: () => {
			checkGeneration += 1
			activeInstallToken += 1
			const previousRid = get().availableUpdate?.rid
			void closeUpdateResource(previousRid)
			set({
				availableUpdate: null,
				dismissed: false,
				isInstalling: false,
				downloadProgress: null,
				installError: null,
				checkStatus: "idle",
			})
		},

		checkForUpdates: async (options) => {
			const silent = options?.silent === true
			if (!isTauriRuntime() || isAndroidApp()) {
				return
			}
			if (get().checkStatus === "checking" || get().isInstalling) {
				return
			}

			const generation = checkGeneration + 1
			checkGeneration = generation
			set({ checkStatus: "checking", errorMessage: null })

			try {
				const rawResult = await invoke<unknown>("plugin:updater|check", {
					headers: null,
					timeout: null,
					proxy: null,
					target: null,
				})

				if (generation !== checkGeneration || get().isInstalling) {
					void closeUpdateResource(readNumericRid(rawResult))
					return
				}

				const previousRid = get().availableUpdate?.rid
				if (rawResult === null || rawResult === undefined) {
					void closeUpdateResource(previousRid)
					set({
						availableUpdate: null,
						checkStatus: "upToDate",
						lastCheckedAt: Date.now(),
						errorMessage: null,
						installError: null,
					})
					return
				}

				const metadata = parseUpdaterMetadata(rawResult)
				if (!metadata) {
					void closeUpdateResource(readNumericRid(rawResult))
					throw new Error(i18n.t("errors.updater.invalidMetadata"))
				}

				void closeUpdateResource(previousRid)
				const cleanVersion = metadata.version.replace(/^v/, "")
				const notes = metadata.body?.trim() || i18n.t("errors.updater.defaultNotes")

				set({
					availableUpdate: {
						version: cleanVersion,
						notes,
						changelogUrl: buildChangelogUrl(cleanVersion),
						rid: metadata.rid,
					},
					dismissed: false,
					checkStatus: "available",
					lastCheckedAt: Date.now(),
					errorMessage: null,
					installError: null,
				})
			} catch (error: unknown) {
				if (generation !== checkGeneration) {
					return
				}
				if (silent) {
					console.error("[Ingot] Background update check failed:", error)
					set({ checkStatus: "idle" })
					return
				}
				set({
					checkStatus: "error",
					lastCheckedAt: Date.now(),
					errorMessage: formatUpdaterError(error),
				})
			}
		},

		startInstall: () => {
			const state = get()
			const update = state.availableUpdate
			if (!update || state.isInstalling) {
				return
			}
			if (update.rid === undefined) {
				set({
					installError: i18n.t("errors.updater.previewInstallBlocked"),
				})
				return
			}

			const rid = update.rid
			const token = activeInstallToken + 1
			activeInstallToken = token
			checkGeneration += 1
			let totalBytes: number | null = null
			let downloadedBytes = 0

			const onEvent = new Channel<UpdaterDownloadEvent>()
			onEvent.onmessage = (event) => {
				if (token !== activeInstallToken || get().availableUpdate?.rid !== rid) {
					return
				}
				if (event.event === "Started") {
					totalBytes = event.data.contentLength
					const initialProgress = totalBytes !== null && totalBytes > 0 ? 0 : null
					set({ downloadProgress: initialProgress })
					return
				}
				if (event.event === "Progress") {
					downloadedBytes += event.data.chunkLength
					if (totalBytes !== null && totalBytes > 0) {
						const pct = Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
						set({ downloadProgress: pct })
					}
					return
				}
				if (event.event === "Finished") {
					set({ downloadProgress: 100 })
				}
			}

			set({ isInstalling: true, downloadProgress: null, installError: null })

			void invoke("plugin:updater|download_and_install", {
				rid,
				onEvent,
				headers: null,
				timeout: null,
				restartAfterInstall: true,
			})
				.then(async () => {
					if (token !== activeInstallToken) {
						return
					}
					void closeUpdateResource(rid)
					if (isWindowsDesktop()) {
						// Windows NSIS/MSI handles restarting after exit when restartAfterInstall is true.
						set({
							isInstalling: false,
							downloadProgress: 100,
							availableUpdate: null,
							checkStatus: "idle",
						})
						return
					}
					try {
						await invoke("plugin:process|restart")
					} catch {
						set({
							isInstalling: false,
							downloadProgress: null,
							availableUpdate: null,
							checkStatus: "idle",
							installError: i18n.t("errors.updater.restartRequired"),
						})
					}
				})
				.catch((error: unknown) => {
					if (token !== activeInstallToken) {
						return
					}
					set({
						isInstalling: false,
						downloadProgress: null,
						installError: formatUpdaterError(error),
					})
				})
				.finally(() => {
					onEvent.onmessage = () => {}
				})
		},
	}
})
