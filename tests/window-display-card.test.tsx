import { fireEvent, render, screen } from "@testing-library/react"
import { Monitor } from "lucide-react"
import { describe, expect, it, vi } from "vitest"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import WindowDisplayCard, {
	WindowDisplayControls,
} from "@/features/settings/components/WindowDisplayCard"
import { DEFAULT_WINDOW_PREFS } from "@/shared/stores/useLauncherPrefsStore"

describe("WindowDisplayCard & WindowResolutionControl", () => {
	it("applies presets, commits clamped dimensions on Enter without submitting enclosing form, and resets to default", () => {
		const onChange = vi.fn()
		const onSubmit = vi.fn((event: { preventDefault: () => void }) => {
			event.preventDefault()
		})

		render(
			<form onSubmit={onSubmit}>
				<WindowDisplayCard
					value={{ fullscreen: false, width: 1280, height: 720 }}
					onChange={onChange}
				/>
			</form>,
		)

		fireEvent.click(screen.getByRole("button", { name: /1920 × 1080/ }))
		expect(onChange).toHaveBeenLastCalledWith({
			fullscreen: false,
			width: 1920,
			height: 1080,
		})

		const widthInput = screen.getByLabelText("Default window width")
		fireEvent.change(widthInput, { target: { value: "99999" } })
		fireEvent.keyDown(widthInput, { key: "Enter" })

		expect(onSubmit).not.toHaveBeenCalled()
		expect(onChange).toHaveBeenLastCalledWith({
			fullscreen: false,
			width: 7680,
			height: 720,
		})

		fireEvent.click(screen.getByRole("button", { name: "Reset window resolution to default" }))
		expect(onChange).toHaveBeenLastCalledWith({
			fullscreen: false,
			width: DEFAULT_WINDOW_PREFS.width,
			height: DEFAULT_WINDOW_PREFS.height,
		})
	})

	it("clears draft dimension text when external value props change", () => {
		const onChange = vi.fn()
		const { rerender } = render(
			<WindowDisplayCard
				value={{ fullscreen: false, width: 1280, height: 720 }}
				onChange={onChange}
			/>,
		)

		const widthInput = screen.getByLabelText("Default window width")
		if (!(widthInput instanceof HTMLInputElement)) {
			throw new Error("Expected width input")
		}
		fireEvent.change(widthInput, { target: { value: "1600" } })
		expect(widthInput.value).toBe("1600")

		rerender(
			<WindowDisplayCard
				value={{ fullscreen: false, width: 1920, height: 1080 }}
				onChange={onChange}
			/>,
		)

		expect(widthInput.value).toBe("1920")
	})

	it("renders inheritedSummary when override is disabled and toggles override via switch", () => {
		const onToggle = vi.fn()

		const { rerender } = render(
			<SettingsSectionCard>
				<SettingsSectionCard.Header>
					<SettingsSectionCard.Heading
						icon={Monitor}
						title="Window & Display"
						description="Using global default: 1280 × 720 (Windowed)"
					/>
					<SettingsSectionCard.OverrideToggle
						label="Override global window settings"
						checked={false}
						onCheckedChange={onToggle}
					/>
				</SettingsSectionCard.Header>
				<SettingsSectionCard.CollapsibleBody open={false}>
					<WindowDisplayControls
						value={{ fullscreen: false, width: 1280, height: 720 }}
						onChange={vi.fn()}
					/>
				</SettingsSectionCard.CollapsibleBody>
			</SettingsSectionCard>,
		)

		expect(screen.getByText("Using global default: 1280 × 720 (Windowed)")).toBeTruthy()
		expect(screen.queryByLabelText("Default window width")).toBeNull()

		fireEvent.click(screen.getByRole("switch"))
		expect(onToggle).toHaveBeenCalledWith(true)

		rerender(
			<SettingsSectionCard>
				<SettingsSectionCard.Header>
					<SettingsSectionCard.Heading
						icon={Monitor}
						title="Window & Display"
						description="Configure window size"
					/>
					<SettingsSectionCard.OverrideToggle
						label="Override global window settings"
						checked={true}
						onCheckedChange={onToggle}
					/>
				</SettingsSectionCard.Header>
				<SettingsSectionCard.CollapsibleBody open={true}>
					<WindowDisplayControls
						value={{ fullscreen: false, width: 1280, height: 720 }}
						onChange={vi.fn()}
					/>
				</SettingsSectionCard.CollapsibleBody>
			</SettingsSectionCard>,
		)

		expect(screen.getByLabelText("Default window width")).toBeTruthy()
	})
})
