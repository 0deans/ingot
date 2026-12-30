import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { UnifiedContentItem } from "@/bindings"
import type * as ContentApi from "@/features/modpacks/api/contentApi"
import VersionInstallDrawer from "@/features/modpacks/components/VersionInstallDrawer"
import { useContentInstallStore } from "@/shared/stores/useContentInstallStore"

const mutations = vi.hoisted(() => ({
	installFile: vi.fn().mockResolvedValue("installed"),
	installPack: vi.fn(),
}))
const loading = vi.hoisted(() => ({ details: false, instances: false }))

vi.mock("@/features/modpacks/api/contentApi", async (importOriginal) => ({
	...(await importOriginal<typeof ContentApi>()),
	useContentDetails: () => {
		if (loading.details) {
			return { data: undefined, isPending: true, isError: false }
		}
		return {
			data: {
				versions: [
					{
						id: "release",
						name: "Release",
						versionNumber: "1.0",
						versionType: "release",
						datePublished: "2025-01-01",
						gameVersions: ["1.20.1"],
						loaders: ["fabric"],
						filename: "mod.jar",
						downloadUrl: "https://example.com/mod.jar",
					},
					{
						id: "forge-release",
						name: "Forge Release",
						versionNumber: "1.0",
						versionType: "release",
						datePublished: "2025-01-01",
						gameVersions: ["1.20.1"],
						loaders: ["forge"],
						filename: "forge.jar",
						downloadUrl: "https://example.com/forge.jar",
					},
				],
			},
			isPending: false,
			isError: false,
		}
	},
	useInstallContentFile: () => {
		return { mutateAsync: mutations.installFile }
	},
	useInstallModpackInstance: () => {
		return { mutateAsync: mutations.installPack }
	},
}))

vi.mock("@/features/play/api/instancesApi", () => ({
	useInstances: () => {
		if (loading.instances) {
			return { data: undefined, isPending: true, isError: false, isSuccess: false }
		}
		return {
			data: [
				{ id: "quilt", name: "Quilt", gameVersion: "1.20.1", loader: "quilt" },
				{ id: "vanilla", name: "Vanilla", gameVersion: "1.20.1", loader: "vanilla" },
				{ id: "forge", name: "Forge", gameVersion: "1.20.1", loader: "forge" },
			],
			isPending: false,
			isError: false,
			isSuccess: true,
		}
	},
}))

const item: UnifiedContentItem = {
	id: "mr:project",
	source: "modrinth",
	projectType: "mod",
	slug: "project",
	title: "Project",
	description: "",
	author: "Author",
	iconUrl: null,
	downloads: 0,
	follows: null,
	categories: [],
	latestVersion: null,
	gameVersions: [],
	loaders: [],
	websiteUrl: null,
	dateModified: null,
}

const renderDrawer = () => {
	const client = new QueryClient()
	return render(
		<QueryClientProvider client={client}>
			<VersionInstallDrawer item={item} targetInstanceId="quilt" onClose={vi.fn()} />
		</QueryClientProvider>,
	)
}

describe("content install drawer", () => {
	beforeEach(() => {
		useContentInstallStore.setState({ activeInstalls: {} })
	})

	it("keeps target and release locked while allowing dismissal and remembering active install across reopen", async () => {
		const operation = Promise.withResolvers<string>()
		mutations.installFile.mockImplementationOnce(() => {
			return operation.promise
		})
		const client = new QueryClient()
		const view = render(
			<QueryClientProvider client={client}>
				<VersionInstallDrawer item={item} targetInstanceId="quilt" onClose={vi.fn()} />
			</QueryClientProvider>,
		)
		const user = userEvent.setup()
		await user.click(screen.getByRole("button", { name: /^install$/i }))

		const target = screen.getByRole("combobox", { name: /target instance/i })
		const release = screen.getByRole("button", { name: /choose version/i })
		const close = screen.getByRole("button", { name: /^close$/i })
		expect(target.hasAttribute("disabled")).toBe(true)
		expect(release.hasAttribute("disabled")).toBe(true)
		expect(close.hasAttribute("disabled")).toBe(false)
		expect(Object.keys(useContentInstallStore.getState().activeInstalls)).toHaveLength(1)
		expect(screen.getByText(/continues in background & game processes/i)).toBeTruthy()

		// Simulate closing and reopening the drawer while the download is still running.
		view.unmount()
		render(
			<QueryClientProvider client={client}>
				<VersionInstallDrawer item={item} targetInstanceId="quilt" onClose={vi.fn()} />
			</QueryClientProvider>,
		)
		expect(
			screen.getByRole("combobox", { name: /target instance/i }).hasAttribute("disabled"),
		).toBe(true)
		expect(screen.getByRole("button", { name: /choose version/i }).hasAttribute("disabled")).toBe(
			true,
		)
		expect(screen.getByText(/continues in background & game processes/i)).toBeTruthy()

		await act(async () => {
			operation.resolve("installed")
			await operation.promise
		})
		expect(Object.keys(useContentInstallStore.getState().activeInstalls)).toHaveLength(0)
		expect(
			screen.getByRole("combobox", { name: /target instance/i }).hasAttribute("disabled"),
		).toBe(false)
		expect(screen.getByRole("button", { name: /choose version/i }).hasAttribute("disabled")).toBe(
			false,
		)
	})

	it("shows loading placeholders only for fields awaiting data", () => {
		loading.details = true
		loading.instances = true
		const view = renderDrawer()
		expect(screen.getAllByRole("status")).toHaveLength(2)
		expect(screen.getByRole("button", { name: /^install$/i }).hasAttribute("disabled")).toBe(true)
		loading.details = false
		loading.instances = false
		view.rerender(
			<QueryClientProvider client={new QueryClient()}>
				<VersionInstallDrawer item={item} targetInstanceId="quilt" onClose={vi.fn()} />
			</QueryClientProvider>,
		)
		expect(screen.queryByRole("status")).toBeNull()
		expect(screen.getByRole("combobox", { name: /target instance/i })).toBeTruthy()
		expect(screen.getByRole("button", { name: /choose version/i })).toBeTruthy()
	})

	it("reselects a compatible release when switching loaders", async () => {
		renderDrawer()
		const user = userEvent.setup()
		await user.click(screen.getByRole("combobox", { name: /target instance/i }))
		await user.click(await screen.findByRole("option", { name: /forge/i }))
		expect(screen.getByRole("button", { name: /choose version/i }).textContent).toContain(
			"Forge Release",
		)
	})

	it("installs a compatible release without asking to replace an absent file", async () => {
		mutations.installFile.mockReset().mockResolvedValue("installed")
		renderDrawer()
		expect(screen.queryByText(/file already exists/i)).toBeNull()
		const install = screen.getByRole("button", { name: /^install$/i })
		expect(install.hasAttribute("disabled")).toBe(false)
		await userEvent.click(install)
		expect(mutations.installFile).toHaveBeenCalledWith({
			instanceId: "quilt",
			projectType: "mod",
			downloadUrl: "https://example.com/mod.jar",
			filename: "mod.jar",
			mode: "create",
		})
	})

	it("asks to replace only after a collision and retries only after confirmation", async () => {
		mutations.installFile
			.mockReset()
			.mockRejectedValueOnce({ kind: "conflict", message: "mod.jar" })
			.mockResolvedValue("installed")
		renderDrawer()
		const user = userEvent.setup()
		await user.click(screen.getByRole("button", { name: /^install$/i }))
		const replace = await screen.findByRole("button", { name: /^replace$/i })
		expect(mutations.installFile).toHaveBeenCalledTimes(1)
		await user.click(replace)
		expect(mutations.installFile).toHaveBeenLastCalledWith({
			instanceId: "quilt",
			projectType: "mod",
			downloadUrl: "https://example.com/mod.jar",
			filename: "mod.jar",
			mode: "replace",
		})
	})

	it("blocks installation for an incompatible target", async () => {
		renderDrawer()
		const user = userEvent.setup()
		await user.click(screen.getByRole("combobox", { name: /target instance/i }))
		await user.click(await screen.findByRole("option", { name: /vanilla/i }))
		expect(screen.getByRole("button", { name: /^install$/i }).hasAttribute("disabled")).toBe(true)
	})
})
