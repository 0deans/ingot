import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { InstanceConfig } from "@/bindings"
import InstanceSettingsPage from "@/features/instance-detail/InstanceSettingsPage"
import {
	buildInstanceSettingsDefaults,
	instanceSettingsSchema,
} from "@/features/instance-detail/instanceSettingsSchemas"

const baseInstance: InstanceConfig = {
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

let mockInstance: InstanceConfig = { ...baseInstance }
const mockUpdateMutate = vi.fn()

vi.mock("@tanstack/react-router", () => {
	return {
		Link: ({
			children,
			className,
		}: {
			children: ReactNode
			className?: string
			to?: string
			params?: Record<string, string>
		}) => {
			return <a className={className}>{children}</a>
		},
		useNavigate: () => {
			return vi.fn()
		},
		useRouter: () => {
			return { preloadRoute: vi.fn() }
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

vi.mock("@/features/play/api/instancesApi", () => {
	return {
		useInstances: () => {
			return { data: [mockInstance] }
		},
		useUpdateInstance: () => {
			return { mutate: mockUpdateMutate, mutateAsync: mockUpdateMutate, isPending: false }
		},
		useDeleteInstance: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useDuplicateInstance: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useOpenInstanceFolder: () => {
			return { mutate: vi.fn(), isPending: false }
		},
	}
})

vi.mock("@/features/instance-detail/api/instanceVersionChangeApi", () => {
	return {
		useInstanceVersionTransactionStatus: () => {
			return { data: undefined }
		},
	}
})

vi.mock("@/features/instance-detail/api/instanceSyncApi", () => {
	return {
		usePushInstanceSync: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		usePullInstanceSync: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useExportInstanceCategoryToShared: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useResolveSyncConflict: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useSharedSyncStatus: () => {
			return { data: undefined, isLoading: false }
		},
		useSyncConflict: () => {
			return { data: null, isLoading: false }
		},
	}
})

vi.mock("@/features/settings/api/settingsApi", () => {
	return {
		useSystemMemory: () => {
			return { data: { totalMb: 16384 } }
		},
		useMemorySettings: () => {
			return { data: { minRamMb: 1024, maxRamMb: 4096 } }
		},
		useWindowSettings: () => {
			return { data: { fullscreen: false, width: 1280, height: 720 } }
		},
		useSyncSettings: () => {
			return {
				data: {
					syncOptions: false,
					syncServers: false,
					syncResourcePacks: false,
					syncCommandHistory: false,
					syncCreativeHotbars: false,
				},
			}
		},
	}
})

beforeEach(() => {
	mockInstance = { ...baseInstance }
	mockUpdateMutate.mockReset()
})

describe("InstanceSettingsPage validation and dirty bar", () => {
	it("shows Save/Discard bar on edits and discards back to saved defaults", () => {
		render(<InstanceSettingsPage instanceId="inst-1" />)

		expect(screen.queryByText("You have unsaved changes")).toBeNull()

		const nameInput = screen.getByLabelText("Instance Name")
		if (!(nameInput instanceof HTMLInputElement)) {
			throw new Error("Expected Instance Name input element")
		}
		fireEvent.change(nameInput, { target: { value: "Modded Survival" } })

		expect(screen.getByText("You have unsaved changes")).toBeTruthy()
		const saveButton = screen.getByRole("button", { name: "Save Changes" })
		if (!(saveButton instanceof HTMLButtonElement)) {
			throw new Error("Expected Save Changes button")
		}
		expect(saveButton.disabled).toBe(false)

		fireEvent.click(screen.getByRole("button", { name: "Discard" }))
		expect(nameInput.value).toBe("Survival Pack")
	})

	it("rejects empty name before submitting, clamps inverted persisted memory, and saves valid input", async () => {
		mockInstance = {
			...baseInstance,
			memoryMinMb: 6144,
			memoryMaxMb: 4096,
		}
		const { container } = render(<InstanceSettingsPage instanceId="inst-1" />)

		const nameInput = screen.getByLabelText("Instance Name")
		fireEvent.change(nameInput, { target: { value: "   " } })
		fireEvent.blur(nameInput)
		expect(screen.getByText("Instance name is required.")).toBeTruthy()
		const form = container.querySelector("form")
		expect(form).not.toBeNull()
		if (form) {
			await act(async () => {
				fireEvent.submit(form)
			})
		}

		await waitFor(() => {
			expect(mockUpdateMutate).not.toHaveBeenCalled()
		})

		fireEvent.change(nameInput, { target: { value: "Valid Pack" } })
		if (form) {
			await act(async () => {
				fireEvent.submit(form)
			})
		}
		await waitFor(() => {
			expect(mockUpdateMutate).toHaveBeenCalledTimes(1)
		})
		expect(mockUpdateMutate.mock.calls[0]?.[0]).toMatchObject({
			id: "inst-1",
			name: "Valid Pack",
			memoryMinMb: 4096,
			memoryMaxMb: 4096,
		})

		fireEvent.click(screen.getByRole("button", { name: "6 GB" }))
		if (form) {
			await act(async () => {
				fireEvent.submit(form)
			})
		}

		await waitFor(() => {
			expect(mockUpdateMutate).toHaveBeenCalledTimes(2)
		})
		expect(mockUpdateMutate.mock.calls[1]?.[0]).toMatchObject({
			id: "inst-1",
			name: "Valid Pack",
			memoryMinMb: 3072,
			memoryMaxMb: 6144,
		})
	})

	it("rejects minRamExceedsMax in instanceSettingsSchema when overrideMemory is enabled", () => {
		const defaults = buildInstanceSettingsDefaults(baseInstance, {
			minRamMb: 1024,
			maxRamMb: 4096,
			fullscreen: false,
			width: 1280,
			height: 720,
			sync: undefined,
		})

		const result = instanceSettingsSchema.safeParse({
			...defaults,
			overrideMemory: true,
			memoryMinMb: 6144,
			memoryMaxMb: 4096,
		})

		expect(result.success).toBe(false)
		if (!result.success) {
			expect(result.error.issues).toContainEqual(
				expect.objectContaining({
					path: ["memoryMinMb"],
					message: "instances.validation.minRamExceedsMax",
				}),
			)
		}
	})
})
