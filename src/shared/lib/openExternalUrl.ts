import { invoke } from "@tauri-apps/api/core"
import { i18n } from "@/shared/i18n/i18n"
import { isAndroidApp } from "@/shared/lib/platform"
import { isTauriRuntime } from "@/shared/lib/tauriCommands"
import { toast } from "@/shared/ui/sonner"

const isSafeExternalUrl = (rawUrl: string): boolean => {
	try {
		const parsed = new URL(rawUrl)
		return parsed.protocol === "http:" || parsed.protocol === "https:"
	} catch {
		return false
	}
}

export const openExternalUrl = async (url: string): Promise<void> => {
	if (!isSafeExternalUrl(url)) {
		throw new Error(i18n.t("errors.unsupportedExternalUrl"))
	}
	if (isTauriRuntime()) {
		await invoke("plugin:opener|open_url", { url, with: null })
		return
	}
	const opened = window.open(url, "_blank", "noopener,noreferrer")
	if (!opened) {
		throw new Error(i18n.t("errors.browserBlockedExternalLink"))
	}
}

const findExternalBlankAnchor = (target: EventTarget | null): HTMLAnchorElement | null => {
	if (!(target instanceof Element)) {
		return null
	}
	const anchor = target.closest("a[href]")
	if (!(anchor instanceof HTMLAnchorElement)) {
		return null
	}
	if (anchor.target !== "_blank") {
		return null
	}
	if (!isSafeExternalUrl(anchor.href)) {
		return null
	}
	return anchor
}

export const installAndroidExternalLinkInterceptor = (): (() => void) => {
	if (!isAndroidApp()) {
		return () => {}
	}

	const handleClick = (event: MouseEvent) => {
		if (event.defaultPrevented || event.button !== 0) {
			return
		}
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
			return
		}
		const anchor = findExternalBlankAnchor(event.target)
		if (!anchor) {
			return
		}
		event.preventDefault()
		void openExternalUrl(anchor.href).catch((error: unknown) => {
			console.error("[Ingot] Failed to open external URL:", error)
			toast.error(i18n.t("errors.openExternalLinkFailed"), { description: anchor.href })
		})
	}

	document.addEventListener("click", handleClick)
	return () => {
		document.removeEventListener("click", handleClick)
	}
}
