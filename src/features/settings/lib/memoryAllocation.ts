import { formatGigabytesNumber } from "@/shared/i18n/formatters"

export const RAM_PRESETS_GB = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32] as const

export interface JavaMemoryRangeValue {
	minRamMb: number
	maxRamMb: number
}

const MEMORY_STEP_MB = 256
const MINIMUM_MEMORY_MB = MEMORY_STEP_MB

export const getMaxAllocatableMemoryMb = (totalMemoryMb: number): number => {
	if (!Number.isFinite(totalMemoryMb) || totalMemoryMb <= 0) {
		return 0
	}

	const reservedMemoryMb = Math.ceil((totalMemoryMb * 0.25) / MEMORY_STEP_MB) * MEMORY_STEP_MB
	const remainingMemoryMb = totalMemoryMb - reservedMemoryMb
	const allocatableMemoryMb = Math.floor(remainingMemoryMb / MEMORY_STEP_MB) * MEMORY_STEP_MB

	if (allocatableMemoryMb < MINIMUM_MEMORY_MB) {
		return 0
	}

	return allocatableMemoryMb
}

/**
 * Android requires a larger RAM reserve than desktop to keep the OS, WebView,
 * GPU driver, and JVM off-heap/Metaspace allocations below the Low Memory Killer threshold.
 */
export const getAndroidMaxAllocatableMemoryMb = (totalMemoryMb: number): number => {
	if (!Number.isFinite(totalMemoryMb) || totalMemoryMb <= 0) {
		return 0
	}

	const percentReserve = Math.ceil((totalMemoryMb * 0.5) / MEMORY_STEP_MB) * MEMORY_STEP_MB
	const reservedMemoryMb = totalMemoryMb > 3072 ? Math.max(percentReserve, 2048) : percentReserve
	const remainingMemoryMb = totalMemoryMb - reservedMemoryMb
	const allocatableMemoryMb = Math.floor(remainingMemoryMb / MEMORY_STEP_MB) * MEMORY_STEP_MB

	if (allocatableMemoryMb < MINIMUM_MEMORY_MB) {
		return 0
	}

	return allocatableMemoryMb
}

export const getPlatformMaxAllocatableMemoryMb = (
	totalMemoryMb: number,
	isAndroid: boolean,
): number => {
	if (isAndroid) {
		return getAndroidMaxAllocatableMemoryMb(totalMemoryMb)
	}
	return getMaxAllocatableMemoryMb(totalMemoryMb)
}

export const formatRamGb = (memoryMb: number, locale?: string): string => {
	return formatGigabytesNumber(memoryMb, locale)
}

export const clampMemoryRange = (
	range: JavaMemoryRangeValue,
	maxAllocatableMemoryMb: number,
): JavaMemoryRangeValue => {
	const maximum = Math.max(MINIMUM_MEMORY_MB, maxAllocatableMemoryMb)
	const maxRamMb = Math.min(maximum, Math.max(MINIMUM_MEMORY_MB, range.maxRamMb))
	const minRamMb = Math.min(maxRamMb, Math.max(MINIMUM_MEMORY_MB, range.minRamMb))

	return { minRamMb, maxRamMb }
}
