import { i18n } from "@/shared/i18n/i18n"
import { isPairingQrScannerAvailable } from "@/shared/lib/platform"

export const PAIRING_INVITATION_SCHEME = "ingot-pair:"
export const MAX_PAIRING_INVITATION_LENGTH = 2048

export type PairingInvitationValidationError =
	| "empty"
	| "tooLong"
	| "disallowedChars"
	| "disallowedUrl"
	| "invalidScheme"

export type PairingInvitationValidationResult =
	| { valid: true; payload: string }
	| { valid: false; reason: PairingInvitationValidationError }

export type QrScanResult =
	| { kind: "scanned"; payload: string }
	| { kind: "cancelled" }
	| { kind: "unavailable"; reason: string }
	| { kind: "failed"; reason: string }

export interface ScanPairingQrCodeOptions {
	signal?: AbortSignal
}

const pendingScans = new Map<string, (result: QrScanResult) => void>()
let scanSequence = 0

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null
}

const readReason = (value: unknown, fallback: string): string => {
	if (typeof value === "string") {
		const trimmed = value.trim()
		if (trimmed.length > 0) {
			return trimmed
		}
	}
	return fallback
}

const containsDisallowedChar = (value: string): boolean => {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index)
		const char = value[index]
		if (code <= 0x1f || code === 0x7f || (char !== undefined && /\s/.test(char))) {
			return true
		}
	}
	return false
}

export const validatePairingInvitationInput = (raw: string): PairingInvitationValidationResult => {
	const trimmed = raw.trim()
	if (trimmed.length === 0) {
		return { valid: false, reason: "empty" }
	}
	if (trimmed.length > MAX_PAIRING_INVITATION_LENGTH) {
		return { valid: false, reason: "tooLong" }
	}
	if (containsDisallowedChar(trimmed)) {
		return { valid: false, reason: "disallowedChars" }
	}
	if (trimmed.includes("://")) {
		return { valid: false, reason: "disallowedUrl" }
	}
	if (!trimmed.startsWith(PAIRING_INVITATION_SCHEME)) {
		return { valid: false, reason: "invalidScheme" }
	}
	return { valid: true, payload: trimmed }
}

const mapNativeQrScanPayload = (raw: Record<string, unknown>): QrScanResult => {
	const kind = raw.kind
	if (kind === "scanned") {
		if (typeof raw.payload === "string" && raw.payload.length > 0) {
			return { kind: "scanned", payload: raw.payload }
		}
		return { kind: "failed", reason: i18n.t("errors.qrScanner.emptyCode") }
	}
	if (kind === "cancelled") {
		return { kind: "cancelled" }
	}
	if (kind === "unavailable") {
		return {
			kind: "unavailable",
			reason: readReason(raw.reason, i18n.t("errors.qrScanner.unavailable")),
		}
	}
	if (kind === "failed") {
		return {
			kind: "failed",
			reason: readReason(raw.reason, i18n.t("errors.qrScanner.failed")),
		}
	}
	return { kind: "failed", reason: i18n.t("errors.qrScanner.unrecognized") }
}

const cleanupGlobalHandlerIfIdle = (): void => {
	if (typeof window === "undefined") {
		return
	}
	if (pendingScans.size === 0 && window.__INGOT_ON_QR_SCAN_RESULT__ === handleNativeQrScanResult) {
		delete window.__INGOT_ON_QR_SCAN_RESULT__
	}
}

const handleNativeQrScanResult = (rawResult: unknown): void => {
	if (!isRecord(rawResult)) {
		return
	}
	const requestId = rawResult.requestId
	if (typeof requestId !== "string" || requestId.length === 0) {
		return
	}
	const resolve = pendingScans.get(requestId)
	if (!resolve) {
		return
	}
	pendingScans.delete(requestId)
	cleanupGlobalHandlerIfIdle()
	resolve(mapNativeQrScanPayload(rawResult))
}

const cancelSupersededPendingScans = (): void => {
	if (pendingScans.size === 0) {
		return
	}
	const entries = Array.from(pendingScans.entries())
	pendingScans.clear()
	for (const [id, resolve] of entries) {
		try {
			window.IngotHost?.cancelPairingQrScan?.(id)
		} catch {
			// Ignore host bridge errors while superseding an earlier scan request.
		}
		resolve({ kind: "cancelled" })
	}
	cleanupGlobalHandlerIfIdle()
}

export const scanPairingQrCode = (options?: ScanPairingQrCodeOptions): Promise<QrScanResult> => {
	const signal = options?.signal
	if (signal?.aborted) {
		return Promise.resolve({ kind: "cancelled" })
	}
	if (!isPairingQrScannerAvailable()) {
		return Promise.resolve({
			kind: "unavailable",
			reason: i18n.t("errors.qrScanner.unavailable"),
		})
	}
	const scanBridge = window.IngotHost?.scanPairingQrCode
	if (typeof scanBridge !== "function") {
		return Promise.resolve({
			kind: "unavailable",
			reason: i18n.t("errors.qrScanner.unavailable"),
		})
	}

	cancelSupersededPendingScans()

	scanSequence += 1
	const requestId = `qr_${Date.now().toString(36)}_${scanSequence}`

	return new Promise<QrScanResult>((resolve) => {
		let settled = false
		let onAbort: (() => void) | null = null

		const settle = (result: QrScanResult): void => {
			if (settled) {
				return
			}
			settled = true
			pendingScans.delete(requestId)
			if (signal && onAbort) {
				signal.removeEventListener("abort", onAbort)
			}
			cleanupGlobalHandlerIfIdle()
			resolve(result)
		}

		if (signal) {
			onAbort = () => {
				try {
					window.IngotHost?.cancelPairingQrScan?.(requestId)
				} catch {
					// Ignore bridge cancellation failures during teardown.
				}
				settle({ kind: "cancelled" })
			}
			signal.addEventListener("abort", onAbort, { once: true })
		}

		pendingScans.set(requestId, settle)
		window.__INGOT_ON_QR_SCAN_RESULT__ = handleNativeQrScanResult

		try {
			scanBridge.call(window.IngotHost, requestId)
		} catch (error: unknown) {
			const reason =
				error instanceof Error && error.message.trim().length > 0
					? error.message.trim()
					: i18n.t("errors.qrScanner.startFailed")
			settle({ kind: "failed", reason })
		}
	})
}
