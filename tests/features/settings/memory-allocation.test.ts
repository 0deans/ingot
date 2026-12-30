import { describe, expect, it } from "vitest"
import {
	clampMemoryRange,
	getAndroidMaxAllocatableMemoryMb,
	getMaxAllocatableMemoryMb,
	getPlatformMaxAllocatableMemoryMb,
} from "@/features/settings/lib/memoryAllocation"

describe("getAndroidMaxAllocatableMemoryMb", () => {
	it("returns zero for non-positive or non-finite inputs", () => {
		expect(getAndroidMaxAllocatableMemoryMb(0)).toBe(0)
		expect(getAndroidMaxAllocatableMemoryMb(-4096)).toBe(0)
		expect(getAndroidMaxAllocatableMemoryMb(Number.NaN)).toBe(0)
		expect(getAndroidMaxAllocatableMemoryMb(Number.POSITIVE_INFINITY)).toBe(0)
	})

	it("reserves 50% RAM rounded up to 256 MB and enforces at least 2048 MB reserve above 3072 MB", () => {
		expect(getAndroidMaxAllocatableMemoryMb(2048)).toBe(1024)
		expect(getAndroidMaxAllocatableMemoryMb(3072)).toBe(1536)
		expect(getAndroidMaxAllocatableMemoryMb(3584)).toBe(1536)
		expect(getAndroidMaxAllocatableMemoryMb(4096)).toBe(2048)
		expect(getAndroidMaxAllocatableMemoryMb(6144)).toBe(3072)
		expect(getAndroidMaxAllocatableMemoryMb(8192)).toBe(4096)
		expect(getAndroidMaxAllocatableMemoryMb(12288)).toBe(6144)
	})

	it("returns zero when less than one allocation step remains", () => {
		expect(getAndroidMaxAllocatableMemoryMb(256)).toBe(0)
		expect(getAndroidMaxAllocatableMemoryMb(384)).toBe(0)
	})
})

describe("getPlatformMaxAllocatableMemoryMb", () => {
	it("matches desktop limit when isAndroid is false and Android limit when true", () => {
		expect(getPlatformMaxAllocatableMemoryMb(8192, false)).toBe(getMaxAllocatableMemoryMb(8192))
		expect(getPlatformMaxAllocatableMemoryMb(8192, true)).toBe(
			getAndroidMaxAllocatableMemoryMb(8192),
		)
		expect(getPlatformMaxAllocatableMemoryMb(8192, true)).toBeLessThan(
			getPlatformMaxAllocatableMemoryMb(8192, false),
		)
	})

	it("clamps requested memory ranges against the Android maximum", () => {
		const androidCap = getPlatformMaxAllocatableMemoryMb(4096, true)
		expect(clampMemoryRange({ minRamMb: 3072, maxRamMb: 4096 }, androidCap)).toEqual({
			minRamMb: 2048,
			maxRamMb: 2048,
		})
	})
})
