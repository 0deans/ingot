import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it, vi } from "vitest"
import type { IntegrationPreferences, IntegrationSettings } from "@/bindings"
import IntegrationsNetworkCard from "@/features/settings/components/IntegrationsNetworkCard"

const api = vi.hoisted(() => {
	return {
		get_integration_preferences: vi.fn<() => Promise<IntegrationPreferences>>(),
		set_integration_preferences:
			vi.fn<(settings: IntegrationSettings) => Promise<IntegrationPreferences>>(),
	}
})

vi.mock("@/shared/api/rpc", () => {
	return { rpc: { settings: api } }
})

vi.mock("@/features/play/hooks/useInstanceRuntime", () => {
	return {
		useSelectedInstance: () => {
			return { selectedInstance: { icon: "https://example.org/instance.png" } }
		},
	}
})

it("loads saved settings and saves the worker preset and Discord opt-in", async () => {
	const settings: IntegrationSettings = {
		assetWorkers: "eight",
		discordPresence: false,
	}
	api.get_integration_preferences.mockResolvedValue({
		settings,
		discordSupported: true,
		discordConfigured: true,
	})
	api.set_integration_preferences.mockImplementation(async (updated) => {
		return {
			settings: updated,
			discordSupported: true,
			discordConfigured: true,
		}
	})
	const user = userEvent.setup()

	render(
		<QueryClientProvider client={new QueryClient()}>
			<IntegrationsNetworkCard />
		</QueryClientProvider>,
	)

	expect(await screen.findByRole("button", { name: "8", pressed: true })).toBeTruthy()
	const toggle = screen.getByRole("switch", { name: "Discord Rich Presence" })
	expect(toggle.getAttribute("aria-disabled")).not.toBe("true")
	expect(screen.queryByRole("textbox")).toBeNull()
	await user.click(screen.getByRole("button", { name: "12" }))
	await screen.findByRole("button", { name: "12", pressed: true })
	expect(api.set_integration_preferences).toHaveBeenLastCalledWith({
		...settings,
		assetWorkers: "twelve",
	})

	await user.click(toggle)
	await screen.findByRole("switch", { name: "Discord Rich Presence", checked: true })
	expect(api.set_integration_preferences).toHaveBeenLastCalledWith({
		assetWorkers: "twelve",
		discordPresence: true,
	})
	expect(screen.getByText("Minecraft 26.2")).toBeTruthy()
	await user.click(screen.getByRole("button", { name: "Minecraft version", pressed: true }))
	await screen.findByRole("button", { name: "Minecraft version", pressed: false })
	expect(screen.queryByText("Minecraft 26.2")?.closest('[aria-hidden="true"]')).toBeTruthy()
	expect(api.set_integration_preferences).toHaveBeenLastCalledWith({
		assetWorkers: "twelve",
		discordPresence: true,
		discordAppearance: { hideGameVersion: true },
	})

	await user.click(await screen.findByRole("radio", { name: "Instance artwork" }))
	expect(document.querySelector("figure img")?.getAttribute("src")).toBe(
		"https://example.org/instance.png",
	)
	const preview = screen.getByRole("presentation", { name: "" })
	fireEvent.error(preview)
	expect(preview.getAttribute("src")).toBe("/loaders/vanilla.svg")
	await user.click(await screen.findByRole("radio", { name: "Custom image" }))
	await user.type(
		screen.getByRole("textbox", { name: "Public image URL" }),
		"https://example.org/custom.png",
	)
	await user.click(screen.getByRole("button", { name: "Apply" }))
	expect(document.querySelector("figure img")?.getAttribute("src")).toBe(
		"https://example.org/custom.png",
	)

	await user.click(toggle)
	await screen.findByRole("switch", { name: "Discord Rich Presence", checked: false })
	expect(screen.queryByRole("group", { name: "Activity details" })).toBeNull()
	expect(screen.getByText("Example activity").closest("[inert]")).toBeTruthy()
})

it("hides Discord on unsupported platforms while keeping worker settings available", async () => {
	api.get_integration_preferences.mockResolvedValueOnce({
		settings: { assetWorkers: "eight", discordPresence: true },
		discordSupported: false,
		discordConfigured: false,
	})

	render(
		<QueryClientProvider client={new QueryClient()}>
			<IntegrationsNetworkCard />
		</QueryClientProvider>,
	)

	expect(await screen.findByRole("button", { name: "8", pressed: true })).toBeTruthy()
	expect(screen.queryByText("Discord Rich Presence")).toBeNull()
	expect(screen.queryByRole("switch")).toBeNull()
})
