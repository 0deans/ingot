import { renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useBreakpoint } from "@/features/shell/hooks/useBreakpoint"

afterEach(() => {
	vi.unstubAllGlobals()
})

it("keeps Android navigation mobile at landscape widths", () => {
	vi.stubGlobal("IngotHost", {
		isAndroidApp: () => {
			return true
		},
	})
	vi.stubGlobal("innerWidth", 980)
	const { result } = renderHook(useBreakpoint)
	expect(result.current).toBe("mobile")
})
