import { i18n } from "@/shared/i18n/i18n"

export type ErrorScope = "route" | "shell" | "root"

export interface ExtractedErrorDetails {
	name: string
	message: string
	summary: string
	stack: string | undefined
	isBackendLike: boolean
}

const BACKEND_ERROR_PATTERN =
	/\b(tauri|ipc|rpc|invoke|backend|network|timeout|timed out|failed to fetch|econnrefused)\b/i

const readErrorObjectField = (value: object, key: string): string | undefined => {
	if (!(key in value)) {
		return undefined
	}
	const entry = Object.getOwnPropertyDescriptor(value, key)?.value
	if (typeof entry !== "string") {
		return undefined
	}
	const trimmed = entry.trim()
	return trimmed.length > 0 ? trimmed : undefined
}

export const extractErrorDetails = (error: unknown): ExtractedErrorDetails => {
	const fallbackName = i18n.t("common.errorName")
	const fallbackMessage = i18n.t("errors.unexpected")
	if (error instanceof Error) {
		const name = error.name.trim() || fallbackName
		const message = error.message.trim() || fallbackMessage
		const summary = message.startsWith(`${name}:`) ? message : `${name}: ${message}`
		const stack = error.stack?.trim()
		return {
			name,
			message,
			summary,
			stack: stack && stack.length > 0 ? stack : undefined,
			isBackendLike: BACKEND_ERROR_PATTERN.test(summary),
		}
	}

	if (typeof error === "string") {
		const trimmed = error.trim()
		const message = trimmed.length > 0 ? trimmed : fallbackMessage
		return {
			name: fallbackName,
			message,
			summary: message,
			stack: undefined,
			isBackendLike: BACKEND_ERROR_PATTERN.test(message),
		}
	}

	if (typeof error === "object" && error !== null) {
		const name = readErrorObjectField(error, "name") ?? fallbackName
		const message =
			readErrorObjectField(error, "message") ??
			readErrorObjectField(error, "reason") ??
			fallbackMessage
		const stack = readErrorObjectField(error, "stack")
		const summary = message.startsWith(`${name}:`) ? message : `${name}: ${message}`
		return {
			name,
			message,
			summary,
			stack,
			isBackendLike: BACKEND_ERROR_PATTERN.test(summary),
		}
	}

	return {
		name: fallbackName,
		message: fallbackMessage,
		summary: fallbackMessage,
		stack: undefined,
		isBackendLike: false,
	}
}

export const getSafeAppVersion = (): string | undefined => {
	return typeof APP_VERSION === "string" && APP_VERSION.length > 0 ? APP_VERSION : undefined
}

interface DiagnosticReportInput {
	details: ExtractedErrorDetails
	scope: ErrorScope
	routePath?: string
}

export const buildErrorDiagnosticReport = ({
	details,
	scope,
	routePath,
}: DiagnosticReportInput): string => {
	const appVersion = getSafeAppVersion()
	const lines: string[] = [
		`Ingot Diagnostic Report`,
		`Timestamp: ${new Date().toISOString()}`,
		`Scope: ${scope}`,
	]

	if (appVersion) {
		lines.push(`App Version: v${appVersion}`)
	}

	if (routePath) {
		lines.push(`Route: ${routePath}`)
	}

	lines.push(`Error: ${details.summary}`)

	if (details.stack) {
		lines.push("", "Stack Trace:", details.stack)
	}

	return lines.join("\n")
}
