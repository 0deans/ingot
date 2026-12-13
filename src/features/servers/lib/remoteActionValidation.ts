import type { RemotePlayerAdminVerb } from "@/bindings"

export const MAX_REMOTE_COMMAND_BYTES = 4096
export const MAX_REMOTE_PLAYER_NAME_LEN = 32

export type RemoteConsoleValidationError = "empty" | "tooLong" | "invalidChars" | "leadingSlash"

export type RemotePlayerTargetValidationError =
	| "empty"
	| "tooLong"
	| "invalidChars"
	| "invalidFormat"

export const REMOTE_PLAYER_ADMIN_VERBS: readonly RemotePlayerAdminVerb[] = [
	"kick",
	"ban",
	"pardon",
	"whitelistAdd",
	"whitelistRemove",
	"op",
	"deop",
]

const hasControlOrLineBreak = (value: string): boolean => {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index)
		if (code <= 0x1f || code === 0x7f) {
			return true
		}
	}
	return false
}

const hasDisallowedTargetChar = (value: string): boolean => {
	if (hasControlOrLineBreak(value) || /\s/.test(value)) {
		return true
	}
	return /[\\/;&|]/.test(value)
}

export const validateRemoteConsoleCommand = (raw: string): RemoteConsoleValidationError | null => {
	if (raw.trim().length === 0) {
		return "empty"
	}
	if (new TextEncoder().encode(raw).length > MAX_REMOTE_COMMAND_BYTES) {
		return "tooLong"
	}
	if (hasControlOrLineBreak(raw)) {
		return "invalidChars"
	}
	if (raw.trimStart().startsWith("/")) {
		return "leadingSlash"
	}
	return null
}

export const validateRemotePlayerTarget = (
	raw: string,
): RemotePlayerTargetValidationError | null => {
	if (raw.length === 0) {
		return "empty"
	}
	if (hasDisallowedTargetChar(raw)) {
		return "invalidChars"
	}
	if (raw.length > MAX_REMOTE_PLAYER_NAME_LEN) {
		return "tooLong"
	}
	if (!/^[A-Za-z0-9_]{1,32}$/.test(raw)) {
		return "invalidFormat"
	}
	return null
}
