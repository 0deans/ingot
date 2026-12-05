import { describe, expect, it } from "vitest"
import { MAX_SKIN_FILE_BYTES, validateSkinPngBytes } from "@/features/skins/skinValidation"

const makePngHeader = (width: number, height: number): Uint8Array => {
	const bytes = new Uint8Array(24)
	const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
	for (let i = 0; i < magic.length; i++) {
		bytes[i] = magic[i]
	}
	const view = new DataView(bytes.buffer)
	view.setUint32(16, width, false)
	view.setUint32(20, height, false)
	return bytes
}

describe("skinValidation", () => {
	it("accepts valid 64x64, 64x32, 128x128, and 128x64 PNG headers", () => {
		expect(validateSkinPngBytes(makePngHeader(64, 64), "image/png")).toEqual({
			ok: true,
			width: 64,
			height: 64,
		})
		expect(validateSkinPngBytes(makePngHeader(64, 32), "image/png")).toEqual({
			ok: true,
			width: 64,
			height: 32,
		})
		expect(validateSkinPngBytes(makePngHeader(128, 128), "image/png")).toEqual({
			ok: true,
			width: 128,
			height: 128,
		})
		expect(validateSkinPngBytes(makePngHeader(128, 64), "image/png")).toEqual({
			ok: true,
			width: 128,
			height: 64,
		})
	})

	it("rejects non-PNG mime types, bad signatures, oversized files, and invalid dimensions", () => {
		expect(validateSkinPngBytes(makePngHeader(64, 64), "image/jpeg")).toEqual({
			ok: false,
			error: { kind: "invalidType" },
		})

		expect(validateSkinPngBytes(new Uint8Array(32), "image/png")).toEqual({
			ok: false,
			error: { kind: "invalidSignature" },
		})

		const oversized = new Uint8Array(MAX_SKIN_FILE_BYTES + 1)
		expect(validateSkinPngBytes(oversized, "image/png")).toEqual({
			ok: false,
			error: { kind: "tooLarge" },
		})

		expect(validateSkinPngBytes(makePngHeader(256, 256), "image/png")).toEqual({
			ok: false,
			error: { kind: "invalidDimensions", width: 256, height: 256 },
		})
	})
})
