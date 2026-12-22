import { render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import UpdatesVersionCard from "@/features/settings/components/UpdatesVersionCard"
import type * as PlatformModule from "@/shared/lib/platform"
import { getCurrentAppVersion } from "@/shared/stores/useAppUpdateStore"

const isAndroidAppMock = vi.hoisted(() => {
	return vi.fn(() => {
		return false
	})
})

vi.mock("@/shared/lib/platform", async (importOriginal) => {
	const actual = await importOriginal<typeof PlatformModule>()
	return {
		...actual,
		isAndroidApp: isAndroidAppMock,
	}
})

describe("UpdatesVersionCard", () => {
	beforeEach(() => {
		isAndroidAppMock.mockReturnValue(false)
	})

	it("shows the installed version without desktop updater controls on Android", () => {
		isAndroidAppMock.mockReturnValue(true)
		render(<UpdatesVersionCard />)

		expect(screen.getByText("App Version")).toBeTruthy()
		expect(screen.getByText(`Ingot v${getCurrentAppVersion()}`)).toBeTruthy()
		expect(screen.queryByRole("button", { name: /check for updates/i })).toBeNull()
	})

	it("shows updater controls alongside the version on desktop", () => {
		render(<UpdatesVersionCard />)

		expect(screen.getByText("Updates & Version")).toBeTruthy()
		expect(screen.getByText(`Ingot v${getCurrentAppVersion()}`)).toBeTruthy()
		expect(screen.getByRole("button", { name: /check for updates/i })).toBeTruthy()
	})
})
