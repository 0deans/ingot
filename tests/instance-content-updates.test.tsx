import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ContentUpdateCandidate, InstalledContent, InstanceConfig } from "@/bindings"
import InstanceContentPage from "@/features/instance-detail/InstanceContentPage"
import { toast } from "@/shared/ui/sonner"

const mockInstance: InstanceConfig = {
	id: "inst-1",
	name: "Survival Pack",
	gameVersion: "1.21.4",
	loader: "fabric",
	loaderVersion: "0.16.10",
	javaPath: null,
	memoryMinMb: null,
	memoryMaxMb: null,
	icon: null,
	createdAt: 1_700_000_000,
	lastPlayed: null,
	totalPlayTimeSeconds: 0,
	jvmArgs: null,
	fullscreen: null,
	windowWidth: null,
	windowHeight: null,
	syncOptions: null,
	syncServers: null,
	syncResourcePacks: null,
	syncCommandHistory: null,
	syncCreativeHotbars: null,
	lastSyncedAt: null,
	group: null,
	colorTag: null,
}

const mockItems: InstalledContent[] = [
	{
		fileName: "sodium-fabric.jar",
		category: "mod",
		state: "enabled",
		sizeBytes: 1_024_000,
		modifiedAt: 1_700_000_000,
		origin: { kind: "unknown" },
		metadata: {
			modId: "sodium",
			name: "Sodium",
			version: "0.6.0",
			description: "Modern rendering engine",
			authors: ["jellysquid3"],
			iconDataUrl: null,
			dependencies: [],
		},
	},
	{
		fileName: "lithium-fabric.jar",
		category: "mod",
		state: "enabled",
		sizeBytes: 512_000,
		modifiedAt: 1_700_000_000,
		origin: { kind: "unknown" },
		metadata: {
			modId: "lithium",
			name: "Lithium",
			version: "0.14.0",
			description: "General optimization mod",
			authors: ["jellysquid3"],
			iconDataUrl: null,
			dependencies: [],
		},
	},
]

const mockUpdates: ContentUpdateCandidate[] = [
	{
		fileName: "sodium-fabric.jar",
		title: "Sodium",
		currentVersion: "0.6.0",
		latestVersion: "0.6.5",
		latestVersionId: "ver-sodium",
		downloadUrl: "https://example.com/sodium.jar",
		newFileName: "sodium-fabric-0.6.5.jar",
		channel: "release",
		source: "modrinth",
		sha1: null,
	},
	{
		fileName: "lithium-fabric.jar",
		title: "Lithium",
		currentVersion: "0.14.0",
		latestVersion: "0.14.3",
		latestVersionId: "ver-lithium",
		downloadUrl: "https://example.com/lithium.jar",
		newFileName: "lithium-fabric-0.14.3.jar",
		channel: "release",
		source: "modrinth",
		sha1: null,
	},
]

let activeModItems: InstalledContent[] = mockItems

const mockCheckUpdatesMutateAsync = vi.fn()
const mockApplyUpdatesMutateAsync = vi.fn()
const mockSetEnabledMutate = vi.fn()
const mockSetEnabledBulkMutate = vi.fn()
const mockDeleteMutate = vi.fn()
const mockOpenFolderMutate = vi.fn()
const mockToastError = vi.spyOn(toast, "error")

vi.mock("@tanstack/react-router", () => {
	return {
		useNavigate: () => {
			return vi.fn()
		},
	}
})

vi.mock("@/features/play/hooks/useInstanceRuntime", () => {
	return {
		useInstanceById: () => {
			return { instance: mockInstance, isLoading: false }
		},
		useIsInstanceRunning: () => {
			return false
		},
	}
})

vi.mock("@/features/instance-detail/api/instanceContentApi", () => {
	return {
		instanceContentQueryOptions: () => {
			return { queryKey: ["instanceContent"] }
		},
		useInstanceContent: (_instanceId: string, category: string) => {
			return {
				data: { items: category === "mod" ? activeModItems : [] },
				isLoading: false,
				isPlaceholderData: false,
				isError: false,
				error: null,
			}
		},
		useIdentifyInstanceContent: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useImportLocalContentFile: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useCheckContentUpdates: () => {
			return { mutateAsync: mockCheckUpdatesMutateAsync, isPending: false }
		},
		useApplyContentUpdates: () => {
			return { mutateAsync: mockApplyUpdatesMutateAsync, isPending: false }
		},
		useSetContentEnabled: () => {
			return { mutate: mockSetEnabledMutate, isPending: false }
		},
		useSetContentEnabledBulk: () => {
			return { mutate: mockSetEnabledBulkMutate, isPending: false }
		},
		useDeleteContent: () => {
			return { mutate: mockDeleteMutate, isPending: false }
		},
		useOpenContentFolder: () => {
			return { mutate: mockOpenFolderMutate, isPending: false }
		},
	}
})

interface MutationCallbacks {
	onSuccess?: () => void
	onError?: (err: unknown) => void
	onSettled?: () => void
}

beforeEach(() => {
	activeModItems = mockItems
	mockToastError.mockClear()

	mockCheckUpdatesMutateAsync.mockReset()
	mockCheckUpdatesMutateAsync.mockImplementation(async () => {
		const freshUpdates = mockUpdates.map((candidate) => {
			return { ...candidate }
		})
		return { updates: freshUpdates }
	})

	mockApplyUpdatesMutateAsync.mockReset()
	mockApplyUpdatesMutateAsync.mockResolvedValue(undefined)

	mockSetEnabledMutate.mockReset()
	mockSetEnabledBulkMutate.mockReset()
	mockSetEnabledBulkMutate.mockImplementation(
		(_variables: unknown, options?: MutationCallbacks) => {
			options?.onSuccess?.()
			options?.onSettled?.()
		},
	)

	mockDeleteMutate.mockReset()
	mockDeleteMutate.mockImplementation((_variables: unknown, options?: MutationCallbacks) => {
		options?.onSuccess?.()
		options?.onSettled?.()
	})

	mockOpenFolderMutate.mockReset()
})

describe("InstanceContentPage updates modal", () => {
	it("shows updates modal with interpolated count, toggles cleanly, and keeps items visible without inline scrolling card", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		expect(screen.getByText("Sodium")).toBeTruthy()
		expect(screen.getByText("Lithium")).toBeTruthy()
		expect(screen.queryByRole("dialog")).toBeNull()

		fireEvent.click(screen.getByRole("button", { name: "Check Updates" }))

		await waitFor(() => {
			expect(screen.getByRole("dialog")).toBeTruthy()
		})
		expect(screen.getByText("Updates available")).toBeTruthy()
		expect(screen.getByText("2 item(s) have updates available.")).toBeTruthy()
		expect(screen.getByText("0.6.5")).toBeTruthy()
		expect(screen.getAllByText("0.6.0").length).toBeGreaterThanOrEqual(2)
		expect(screen.getAllByText("Sodium").length).toBeGreaterThanOrEqual(2)
		expect(screen.getAllByText("Lithium").length).toBeGreaterThanOrEqual(2)

		const checkboxes = screen.getAllByRole("checkbox")
		expect(checkboxes.length).toBe(2)
		expect(checkboxes[0]?.getAttribute("aria-checked")).toBe("true")
		fireEvent.click(checkboxes[0])
		expect(checkboxes[0]?.getAttribute("aria-checked")).toBe("false")
		expect(screen.getByText("1 selected")).toBeTruthy()
		expect(screen.getByRole("dialog")).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Select All" }))
		expect(checkboxes[0]?.getAttribute("aria-checked")).toBe("true")
		expect(screen.getByText("2 selected")).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Clear" }))
		const applyButton = screen.getByRole("button", { name: /Apply Updates/i })
		if (!(applyButton instanceof HTMLButtonElement)) {
			throw new Error("Expected Apply Updates button")
		}
		expect(applyButton.disabled).toBe(true)

		fireEvent.click(screen.getByRole("button", { name: "Select All" }))
		expect(applyButton.disabled).toBe(false)

		const closeButtons = screen.getAllByRole("button", { name: "Close" })
		fireEvent.click(closeButtons[0])
		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull()
		})

		fireEvent.click(screen.getByRole("button", { name: /Updates \(2\)/ }))
		await waitFor(() => {
			expect(screen.getByRole("dialog")).toBeTruthy()
		})
		expect(screen.getByText("Updates available")).toBeTruthy()
		expect(mockCheckUpdatesMutateAsync).toHaveBeenCalledTimes(1)
	})

	it("falls back from unexpanded metadata version placeholders to tracked origin or hides badge", () => {
		const prevItems = [...mockItems]
		mockItems.splice(
			0,
			mockItems.length,
			{
				fileName: "anvilpatch-1.1.1.jar",
				category: "mod",
				state: "enabled",
				sizeBytes: 16_900,
				modifiedAt: 1_700_000_000,
				origin: {
					kind: "tracked",
					source: "modrinth",
					projectId: "anvilpatch",
					projectSlug: "anvil-patch-lawful",
					versionId: "v-111",
					versionNumber: "1.1.1",
					title: "Anvil Patch - Lawful",
					iconUrl: null,
				},
				metadata: {
					modId: "anvilpatch",
					name: "Anvil Patch - Lawful",
					version: "${version}",
					description: "Removes anvil level cap",
					authors: ["Lumber Wizard"],
					iconDataUrl: null,
					dependencies: [],
				},
			},
			{
				fileName: "custom-mod.jar",
				category: "mod",
				state: "enabled",
				sizeBytes: 10_000,
				modifiedAt: 1_700_000_000,
				origin: { kind: "unknown" },
				metadata: {
					modId: "custom",
					name: "Custom Mod",
					version: "@VERSION@",
					description: null,
					authors: [],
					iconDataUrl: null,
					dependencies: [],
				},
			},
		)

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		try {
			render(
				<QueryClientProvider client={queryClient}>
					<InstanceContentPage instanceId="inst-1" />
				</QueryClientProvider>,
			)

			expect(screen.getByText("Anvil Patch - Lawful")).toBeTruthy()
			expect(screen.getByText("1.1.1")).toBeTruthy()
			expect(screen.queryByText("${version}")).toBeNull()
			expect(screen.queryByText("@VERSION@")).toBeNull()
		} finally {
			mockItems.splice(0, mockItems.length, ...prevItems)
		}
	})

	it("omits redundant Updates filter tab, shows category-specific empty copy, and supports Reset Filters", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		expect(screen.getByRole("tab", { name: "All" })).toBeTruthy()
		expect(screen.getByRole("tab", { name: "Enabled" })).toBeTruthy()
		expect(screen.getByRole("tab", { name: "Disabled" })).toBeTruthy()
		expect(screen.queryByRole("tab", { name: "Updates" })).toBeNull()

		fireEvent.change(screen.getByPlaceholderText("Search content..."), {
			target: { value: "does-not-exist" },
		})
		await waitFor(() => {
			expect(screen.getByText("No matching mods")).toBeTruthy()
		})
		fireEvent.click(screen.getByRole("button", { name: "Reset Filters" }))
		await waitFor(() => {
			expect(screen.getByText("Sodium")).toBeTruthy()
		})

		fireEvent.click(screen.getByRole("tab", { name: "Shader Packs" }))
		await waitFor(() => {
			expect(screen.getByText("No shader packs installed")).toBeTruthy()
		})
		expect(
			screen.getByText("Add shader packs to enhance lighting, shadows, and visual effects."),
		).toBeTruthy()
		const checkUpdatesBtn = screen.getByRole("button", { name: "Check Updates" })
		if (!(checkUpdatesBtn instanceof HTMLButtonElement)) {
			throw new Error("Expected Check Updates button")
		}
		expect(checkUpdatesBtn.disabled).toBe(true)
	})

	it("applies only checked updates, closes dialog, and resets toolbar button", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Check Updates" }))
		await waitFor(() => {
			expect(screen.getByRole("dialog")).toBeTruthy()
		})

		const checkboxes = screen.getAllByRole("checkbox")
		fireEvent.click(checkboxes[0])
		expect(screen.getByText("1 selected")).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: /Apply Updates/i }))

		await waitFor(() => {
			expect(mockApplyUpdatesMutateAsync).toHaveBeenCalledWith({
				instanceId: "inst-1",
				category: "mod",
				selections: [mockUpdates[1]],
			})
		})

		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull()
		})
		expect(screen.getByRole("button", { name: "Check Updates" })).toBeTruthy()
	})

	it("resets dialog update selections when refreshing candidates", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Check Updates" }))
		await waitFor(() => {
			expect(screen.getByRole("dialog")).toBeTruthy()
		})

		const checkboxes = screen.getAllByRole("checkbox")
		fireEvent.click(checkboxes[0])
		expect(checkboxes[0]?.getAttribute("aria-checked")).toBe("false")
		expect(screen.getByText("1 selected")).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Check Updates" }))

		await waitFor(() => {
			expect(mockCheckUpdatesMutateAsync).toHaveBeenCalledTimes(2)
		})
		await waitFor(() => {
			expect(screen.getByText("2 selected")).toBeTruthy()
		})
		expect(screen.getAllByRole("checkbox")[0]?.getAttribute("aria-checked")).toBe("true")
	})

	it("removes deleted item from selection on single-row delete and cancels confirmation on category switch", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Select Sodium" }))
		expect(screen.getByText("1 selected")).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Delete Sodium" }))
		const confirmPrompt = screen.getByText("Delete Sodium from disk?")
		const confirmBanner = confirmPrompt.parentElement
		if (!confirmBanner) {
			throw new Error("Expected delete confirmation banner")
		}

		fireEvent.click(within(confirmBanner).getByRole("button", { name: "Delete" }))

		expect(mockDeleteMutate).toHaveBeenCalledWith(
			{
				instanceId: "inst-1",
				category: "mod",
				fileNames: ["sodium-fabric.jar"],
			},
			expect.any(Object),
		)
		expect(screen.queryByText("1 selected")).toBeNull()

		fireEvent.click(screen.getByRole("button", { name: "Delete Lithium" }))
		expect(screen.getByText("Delete Lithium from disk?")).toBeTruthy()

		fireEvent.click(screen.getByRole("tab", { name: "Resource Packs" }))
		await waitFor(() => {
			expect(screen.getByText("No resource packs installed")).toBeTruthy()
		})

		fireEvent.click(screen.getByRole("tab", { name: "Mods" }))
		await waitFor(() => {
			expect(screen.getByText("Lithium")).toBeTruthy()
		})
		expect(screen.queryByText("Delete Lithium from disk?")).toBeNull()
	})

	it("calls delete_content for selected files in bulk bar and clears selection on success", () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Select Sodium" }))
		fireEvent.click(screen.getByRole("button", { name: "Select Lithium" }))
		expect(screen.getByText("2 selected")).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Delete" }))
		fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }))

		expect(mockDeleteMutate).toHaveBeenCalledWith(
			{
				instanceId: "inst-1",
				category: "mod",
				fileNames: ["sodium-fabric.jar", "lithium-fabric.jar"],
			},
			expect.any(Object),
		)
		expect(screen.queryByText("2 selected")).toBeNull()
	})

	it("ignores stale update check responses after switching categories", async () => {
		let resolvePendingCheck: ((value: { updates: ContentUpdateCandidate[] }) => void) | null = null
		mockCheckUpdatesMutateAsync.mockImplementationOnce(() => {
			return new Promise((resolve) => {
				resolvePendingCheck = resolve
			})
		})

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Check Updates" }))
		expect(screen.getByRole("button", { name: "Checking updates..." })).toBeTruthy()

		fireEvent.click(screen.getByRole("tab", { name: "Resource Packs" }))
		await waitFor(() => {
			expect(screen.getByText("No resource packs installed")).toBeTruthy()
		})
		expect(screen.getByRole("button", { name: "Check Updates" })).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Checking updates..." })).toBeNull()

		if (!resolvePendingCheck) {
			throw new Error("Expected pending update check resolver")
		}
		const completeStaleCheck: (value: { updates: ContentUpdateCandidate[] }) => void =
			resolvePendingCheck
		completeStaleCheck({ updates: mockUpdates })

		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull()
		})
		expect(screen.getByRole("button", { name: "Check Updates" })).toBeTruthy()
	})

	it("clears selection on bulk disable, surfaces bulk disable errors, and prunes ghost selections", () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		const { rerender } = render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Select Sodium" }))
		expect(screen.getByText("1 selected")).toBeTruthy()

		fireEvent.click(screen.getByRole("button", { name: "Disable" }))
		expect(mockSetEnabledBulkMutate).toHaveBeenCalledWith(
			{
				instanceId: "inst-1",
				category: "mod",
				fileNames: ["sodium-fabric.jar"],
				enabled: false,
			},
			expect.any(Object),
		)
		expect(screen.queryByText("1 selected")).toBeNull()

		mockSetEnabledBulkMutate.mockImplementationOnce(
			(_variables: unknown, options?: MutationCallbacks) => {
				options?.onError?.(new Error("Disk full"))
				options?.onSettled?.()
			},
		)

		fireEvent.click(screen.getByRole("button", { name: "Select Sodium" }))
		fireEvent.click(screen.getByRole("button", { name: "Disable" }))
		expect(mockToastError).toHaveBeenCalledWith("Failed to toggle content state", {
			description: "Error: Disk full",
		})
		expect(screen.getByText("1 selected")).toBeTruthy()

		activeModItems = mockItems.slice(1)
		try {
			rerender(
				<QueryClientProvider client={queryClient}>
					<InstanceContentPage instanceId="inst-1" />
				</QueryClientProvider>,
			)
			expect(screen.queryByText("1 selected")).toBeNull()
		} finally {
			activeModItems = mockItems
		}
	})

	it("shows error toast when opening the content folder fails", async () => {
		mockOpenFolderMutate.mockImplementationOnce(
			(_variables: unknown, options?: MutationCallbacks) => {
				options?.onError?.(new Error("Permission denied"))
			},
		)

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})

		render(
			<QueryClientProvider client={queryClient}>
				<InstanceContentPage instanceId="inst-1" />
			</QueryClientProvider>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Content options" }))
		const openFolderItem = await screen.findByRole("menuitem", { name: "Open Folder" })
		fireEvent.click(openFolderItem)

		expect(mockOpenFolderMutate).toHaveBeenCalledWith(
			{
				instanceId: "inst-1",
				category: "mod",
				world: null,
			},
			expect.any(Object),
		)
		expect(mockToastError).toHaveBeenCalledWith("Failed to open content folder", {
			description: "Error: Permission denied",
		})
	})
})
