export const MAX_SKIN_FILE_BYTES = 2 * 1024 * 1024

const PNG_MAGIC_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

const VALID_SKIN_DIMENSIONS: ReadonlyArray<{ width: number; height: number }> = [
	{ width: 64, height: 64 },
	{ width: 64, height: 32 },
	{ width: 128, height: 128 },
	{ width: 128, height: 64 },
]

export interface SkinDimensionError {
	kind: "invalidDimensions"
	width: number
	height: number
}

export interface SkinSimpleValidationError {
	kind: "invalidType" | "tooLarge" | "invalidSignature"
}

export type SkinValidationError = SkinSimpleValidationError | SkinDimensionError

export type SkinValidationResult =
	| { ok: true; width: number; height: number }
	| { ok: false; error: SkinValidationError }

export const hasPngSignature = (bytes: Uint8Array): boolean => {
	if (bytes.length < PNG_MAGIC_BYTES.length) {
		return false
	}
	for (let i = 0; i < PNG_MAGIC_BYTES.length; i++) {
		if (bytes[i] !== PNG_MAGIC_BYTES[i]) {
			return false
		}
	}
	return true
}

export const readPngDimensions = (bytes: Uint8Array): { width: number; height: number } | null => {
	if (bytes.length < 24 || !hasPngSignature(bytes)) {
		return null
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const width = view.getUint32(16, false)
	const height = view.getUint32(20, false)
	return { width, height }
}

export const isValidSkinDimensions = (width: number, height: number): boolean => {
	return VALID_SKIN_DIMENSIONS.some((entry) => {
		return entry.width === width && entry.height === height
	})
}

export const validateSkinPngBytes = (
	bytes: Uint8Array,
	mimeType: string,
): SkinValidationResult => {
	if (mimeType.length > 0 && mimeType !== "image/png") {
		return { ok: false, error: { kind: "invalidType" } }
	}
	if (bytes.byteLength > MAX_SKIN_FILE_BYTES) {
		return { ok: false, error: { kind: "tooLarge" } }
	}
	const dimensions = readPngDimensions(bytes)
	if (!dimensions) {
		return { ok: false, error: { kind: "invalidSignature" } }
	}
	if (!isValidSkinDimensions(dimensions.width, dimensions.height)) {
		return {
			ok: false,
			error: {
				kind: "invalidDimensions",
				width: dimensions.width,
				height: dimensions.height,
			},
		}
	}
	return { ok: true, width: dimensions.width, height: dimensions.height }
}
