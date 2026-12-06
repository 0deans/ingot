import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type * as TanStackRouter from "@tanstack/react-router"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ConfigFile, ExportMode, PropertyEntry, ServerConfig } from "@/bindings"
import ServerTransferSettings from "@/features/servers/components/ServerTransferSettings"
import ServerIconEditor from "@/features/servers/components/settings/ServerIconEditor"
import ServerSettingsPanel from "@/features/servers/components/settings/ServerSettingsPanel"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"

const server: ServerConfig = {
	id: "server-a",
	name: "Demo server",
	core: "paper",
	gameVersion: "1.21",
	buildNumber: null,
	port: 25565,
	memoryMinMb: 1024,
	memoryMaxMb: 2048,
	icon: null,
	javaPath: null,
	jvmArgs: null,
	autoStart: null,
	sleepEnabled: null,
	idleTimeoutSeconds: null,
	internalPort: null,
	playitEnabled: null,
	playitSecretKey: null,
	createdAt: 0,
	lastRunAt: null,
}

const rpc = vi.hoisted(() => {
	return {
		servers: {
			get_servers: vi.fn<() => Promise<ServerConfig[]>>(),
			update_server: vi.fn<(config: ServerConfig) => Promise<void>>(),
			get_server_icon: vi.fn<(id: string) => Promise<string | null>>(),
			transfer: {
				export_server:
					vi.fn<(id: string, mode: ExportMode, dest: string | null) => Promise<string>>(),
				duplicate_server:
					vi.fn<
						(
							id: string,
							name: string,
							version: string | null,
							build: string | null,
						) => Promise<ServerConfig>
					>(),
			},
			version_change: {
				get_server_version_transaction_status: async () => {
					return { phase: null, isIncomplete: false, canRecover: false, backup: null, error: null }
				},
			},
			config: {
				get_server_properties_all: vi.fn<(id: string) => Promise<PropertyEntry[]>>(),
				set_server_properties_all: vi.fn<(id: string, entries: PropertyEntry[]) => Promise<void>>(),
				list_server_config_files: vi.fn<(id: string) => Promise<ConfigFile[]>>(),
				read_server_config_file: vi.fn<(id: string, path: string) => Promise<string>>(),
				write_server_config_file:
					vi.fn<(id: string, path: string, content: string) => Promise<void>>(),
			},
		},
		versions: {
			get_available_server_core_versions: async () => {
				return ["1.21"]
			},
		},
	}
})

vi.mock("@/shared/api/rpc", () => {
	return { rpc }
})

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const router = await importOriginal<typeof TanStackRouter>()
	return {
		...router,
		useBlocker: () => {
			return { status: "idle" }
		},
	}
})

const renderSettings = (status: ServerRuntimeStatus = "stopped", config = server) => {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	})

	render(
		<QueryClientProvider client={queryClient}>
			<ServerSettingsPanel server={config} status={status} />
		</QueryClientProvider>,
	)
	return userEvent.setup()
}

it("keeps configuration exports available while running and names a stopped server copy", async () => {
	const client = new QueryClient()
	const user = userEvent.setup()
	const onDuplicated = vi.fn()
	const copy = { ...server, id: "server-copy", name: "Demo server copy" }
	rpc.servers.transfer.export_server.mockResolvedValue("server-config.zip")
	rpc.servers.transfer.duplicate_server.mockResolvedValue(copy)

	const view = render(
		<QueryClientProvider client={client}>
			<ServerTransferSettings server={server} status="running" onDuplicated={onDuplicated} />
		</QueryClientProvider>,
	)
	expect(screen.getByRole("button", { name: "Export full archive" })).toHaveProperty(
		"disabled",
		true,
	)
	expect(screen.getByRole("button", { name: "Duplicate server" })).toHaveProperty("disabled", true)
	await user.click(screen.getByRole("button", { name: "Export configuration" }))
	expect(await screen.findByText("Archive saved to server-config.zip")).toBeTruthy()
	view.rerender(
		<QueryClientProvider client={client}>
			<ServerTransferSettings server={server} status="stopped" onDuplicated={onDuplicated} />
		</QueryClientProvider>,
	)
	expect(screen.getByRole("textbox", { name: "Copy name" })).toHaveProperty("value", copy.name)
	await user.click(screen.getByRole("button", { name: "Duplicate server" }))
	await waitFor(() => {
		expect(onDuplicated).toHaveBeenCalledWith(copy)
	})
})

const formFor = (field: HTMLElement): HTMLFormElement => {
	const form = field.closest("form")
	if (!form) {
		throw new Error("Expected a form for this field")
	}
	return form
}

it("applies padding and background to the preview and saves the edited PNG", async () => {
	const bitmap = { width: 64, height: 32, close: vi.fn() }
	const drawImage = vi.fn()
	const fillRect = vi.fn()
	const onSave = vi.fn(async () => {})
	vi.stubGlobal("createImageBitmap", async () => {
		return bitmap
	})
	const originalContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext")
	Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
		configurable: true,
		value(this: HTMLCanvasElement) {
			return { canvas: this, clearRect: vi.fn(), drawImage, fillRect }
		},
	})
	const encode = vi
		.spyOn(HTMLCanvasElement.prototype, "toDataURL")
		.mockReturnValue("data:image/png;base64,dGVzdA==")
	try {
		const user = userEvent.setup()
		const view = render(
			<ServerIconEditor
				source={new File(["image"], "icon.png")}
				editable
				saving={false}
				onClose={vi.fn()}
				onSave={onSave}
			/>,
		)
		const padding = screen.getByRole("slider", { name: /padding/i })
		expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull()
		expect(screen.queryByRole("dialog")).toBeNull()
		expect(onSave).not.toHaveBeenCalled()
		await waitFor(() => {
			expect(padding.matches(":disabled")).toBe(false)
		})
		fireEvent.change(screen.getByRole("slider", { name: /padding/i }), { target: { value: "8" } })
		await user.click(screen.getByRole("switch", { name: "Fit whole image" }))
		await user.click(screen.getByRole("switch", { name: "Solid background" }))
		expect(drawImage).toHaveBeenLastCalledWith(bitmap, 8, 20, 48, 24)
		expect(fillRect).toHaveBeenCalledWith(0, 0, 64, 64)
		await user.click(await screen.findByRole("button", { name: "Save Changes" }))
		expect(onSave).toHaveBeenCalledWith("data:image/png;base64,dGVzdA==", {
			padding: 8,
			contain: true,
			solidBackground: true,
			color: "#171717",
		})
		view.rerender(
			<ServerIconEditor
				key="saved"
				source={new File(["image"], "icon.png")}
				savedOptions={{ padding: 8, contain: true, solidBackground: true, color: "#171717" }}
				editable
				saving={false}
				onClose={vi.fn()}
				onSave={onSave}
			/>,
		)
		expect(screen.getByRole("slider", { name: /padding/i })).toHaveProperty("value", "8")
		expect(
			screen.getByRole("switch", { name: "Solid background" }).getAttribute("aria-checked"),
		).toBe("true")
		expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull()
		view.unmount()
		expect(bitmap.close).toHaveBeenCalled()
	} finally {
		if (originalContext) {
			Object.defineProperty(HTMLCanvasElement.prototype, "getContext", originalContext)
		}
		encode.mockRestore()
		vi.unstubAllGlobals()
	}
})

describe("server settings", () => {
	beforeEach(() => {
		vi.resetAllMocks()
		rpc.servers.get_servers.mockResolvedValue([server])
		rpc.servers.update_server.mockResolvedValue()
		rpc.servers.get_server_icon.mockResolvedValue(null)
		rpc.servers.config.get_server_properties_all.mockResolvedValue([
			{ key: "max-players", value: "20" },
			{ key: "plugin-custom-option", value: "original" },
		])
		rpc.servers.config.set_server_properties_all.mockResolvedValue()
		rpc.servers.config.list_server_config_files.mockResolvedValue([
			{ path: "config/example.yml", size: 18 },
		])
	})

	it("lets an invalid saved whitelist value be repaired using only boolean choices", async () => {
		rpc.servers.config.get_server_properties_all.mockResolvedValue([
			{ key: "white-list", value: "truefdsdsd" },
		])
		const user = renderSettings()
		const whitelist = await screen.findByRole("combobox", { name: /white list/i })
		expect(whitelist.getAttribute("aria-invalid")).toBe("true")
		await user.click(whitelist)
		await user.click(await screen.findByRole("option", { name: "true" }))
		const repaired = await screen.findByRole("switch", { name: /white list/i })
		await user.click(within(formFor(repaired)).getByRole("button", { name: "Save Changes" }))
		await waitFor(() => {
			expect(rpc.servers.config.set_server_properties_all).toHaveBeenCalledWith("server-a", [
				{ key: "white-list", value: "true" },
			])
		})
	})

	it("previews MOTD formatting as the draft changes", async () => {
		renderSettings()
		const motd = await screen.findByRole("textbox", { name: "MOTD" })
		fireEvent.change(motd, { target: { value: "§6§lWelcome" } })
		const preview = screen.getByText("Welcome")
		expect(preview.style.fontWeight).toBe("700")
		expect(preview.style.color).toBe("rgb(255, 170, 0)")
		expect(rpc.servers.config.set_server_properties_all).not.toHaveBeenCalled()
	})

	it("writes only the edited property and preserves unrelated keys", async () => {
		const user = renderSettings()
		const players = await screen.findByRole("textbox", { name: /max players/i })
		await user.clear(players)
		await user.type(players, "24")
		await user.click(within(formFor(players)).getByRole("button", { name: "Save Changes" }))

		expect(rpc.servers.config.set_server_properties_all).toHaveBeenCalledExactlyOnceWith(
			"server-a",
			[{ key: "max-players", value: "24" }],
		)
	})

	it("puts invalid runtime values beside their fields and does not save them", async () => {
		const user = renderSettings()
		const port = screen.getByRole("textbox", { name: "Server port" })
		await user.clear(port)
		await user.type(port, "1e4")
		await user.click(within(formFor(port)).getByRole("button", { name: "Save Changes" }))
		expect(await screen.findByText("Enter a port between 1024 and 65534.")).toBeTruthy()
		expect(port.getAttribute("aria-invalid")).toBe("true")
		expect(rpc.servers.update_server).not.toHaveBeenCalled()

		await user.clear(port)
		await user.type(port, "25566")
		await user.click(within(formFor(port)).getByRole("button", { name: "Save Changes" }))
		expect(rpc.servers.update_server).toHaveBeenCalledExactlyOnceWith({ ...server, port: 25566 })
		expect(port.getAttribute("aria-invalid")).toBe("false")
	})

	it("validates documented properties from the configuration file", async () => {
		rpc.servers.config.get_server_properties_all.mockResolvedValue([
			{ key: "enable-rcon", value: "false" },
			{ key: "rcon.port", value: "25575" },
			{ key: "resource-pack-sha1", value: "" },
			{ key: "plugin-custom-option", value: "original" },
		])
		const user = renderSettings()
		await user.click(await screen.findByRole("button", { name: "Remote access" }))
		await user.click(screen.getByRole("button", { name: "Resource packs" }))
		await user.click(screen.getByRole("button", { name: /other properties/i }))
		const rcon = await screen.findByRole("switch", { name: /enable rcon/i })
		const port = screen.getByRole("textbox", { name: /rcon\.port/i })
		const hash = screen.getByRole("textbox", { name: /resource pack sha1/i })
		const custom = screen.getByRole("textbox", { name: /plugin custom option/i })
		const save = within(formFor(port)).getByRole("button", { name: "Save Changes" })

		await user.click(rcon)
		await user.clear(port)
		await user.type(port, "65536")
		await user.type(hash, "invalid")
		await user.clear(custom)
		await user.type(custom, "enabled-by-plugin")
		await user.click(save)

		expect(port.getAttribute("aria-invalid")).toBe("true")
		expect(hash.getAttribute("aria-invalid")).toBe("true")
		expect(custom.getAttribute("aria-invalid")).toBe("false")
		expect(rpc.servers.config.set_server_properties_all).not.toHaveBeenCalled()

		await user.clear(port)
		await user.type(port, "25576")
		await user.clear(hash)
		await user.click(save)

		await waitFor(() => {
			expect(rpc.servers.config.set_server_properties_all).toHaveBeenCalledExactlyOnceWith(
				"server-a",
				[
					{ key: "enable-rcon", value: "true" },
					{ key: "rcon.port", value: "25576" },
					{ key: "plugin-custom-option", value: "enabled-by-plugin" },
				],
			)
		})
	})

	it("finds properties in collapsed groups and masks credentials", async () => {
		rpc.servers.config.get_server_properties_all.mockResolvedValue([
			{ key: "management-server-secret", value: "test-token" },
		])
		const user = renderSettings()
		const remoteAccess = await screen.findByRole("button", { name: "Remote access" })
		expect(remoteAccess.getAttribute("aria-expanded")).toBe("false")
		expect(screen.queryByLabelText(/management server secret/i)).toBeNull()

		const search = screen.getByRole("textbox", { name: "Find a property" })
		await user.type(search, "management server secret")
		expect(screen.getByLabelText(/management server secret/i)).toHaveProperty("type", "password")
		await user.clear(search)
		expect(
			screen.getByRole("button", { name: "Remote access" }).getAttribute("aria-expanded"),
		).toBe("false")
	})

	it("validates Bedrock ranges and lets an unsupported enum value be repaired", async () => {
		rpc.servers.config.get_server_properties_all.mockResolvedValue([
			{ key: "view-distance", value: "32" },
			{ key: "server-build-radius-ratio", value: "Disabled" },
			{ key: "compression-algorithm", value: "unsupported" },
		])
		const user = renderSettings("stopped", { ...server, core: "bedrock" })
		await user.click(await screen.findByRole("button", { name: "Network" }))
		await user.click(screen.getByRole("button", { name: "Performance" }))
		await user.click(screen.getByRole("button", { name: /other properties/i }))
		const algorithm = await screen.findByRole("combobox", { name: /compression algorithm/i })
		const viewDistance = screen.getByRole("textbox", { name: /view distance/i })
		const ratio = screen.getByRole("textbox", { name: /server build radius ratio/i })
		const save = within(formFor(ratio)).getByRole("button", { name: "Save Changes" })

		expect(algorithm.getAttribute("aria-invalid")).toBe("true")
		await user.click(algorithm)
		const snappy = await screen.findByRole("option", { name: "snappy" })
		expect(screen.queryByRole("option", { name: "unsupported" })).toBeNull()
		await user.click(snappy)
		await user.clear(viewDistance)
		await user.type(viewDistance, "48")
		await user.clear(ratio)
		await user.type(ratio, "1.5")
		await user.click(save)

		expect(ratio.getAttribute("aria-invalid")).toBe("true")
		expect(viewDistance.getAttribute("aria-invalid")).toBe("false")
		expect(rpc.servers.config.set_server_properties_all).not.toHaveBeenCalled()

		await user.clear(ratio)
		await user.type(ratio, "0.5")
		await user.click(save)
		await waitFor(() => {
			expect(rpc.servers.config.set_server_properties_all).toHaveBeenCalledExactlyOnceWith(
				"server-a",
				[
					{ key: "compression-algorithm", value: "snappy" },
					{ key: "view-distance", value: "48" },
					{ key: "server-build-radius-ratio", value: "0.5" },
				],
			)
		})
	})

	it("reveals an invalid property when it is hidden by the search filter", async () => {
		const user = renderSettings()
		const players = await screen.findByRole("textbox", { name: /max players/i })
		const form = formFor(players)
		await user.clear(players)
		await user.type(players, "20x")
		expect(players).toHaveProperty("value", "20x")
		expect(screen.getByText("Enter a whole number.")).toBeTruthy()
		await user.clear(players)
		await user.type(players, "0")
		await user.type(screen.getByRole("textbox", { name: "Find a property" }), "difficulty")
		await user.click(within(form).getByRole("button", { name: "Save Changes" }))
		expect(await screen.findByText("Enter 1 or more.")).toBeTruthy()
		expect(screen.getByRole("textbox", { name: /max players/i }).getAttribute("aria-invalid")).toBe(
			"true",
		)
		expect(rpc.servers.config.set_server_properties_all).not.toHaveBeenCalled()
	})

	it("preserves the file draft and will not save over a concurrent edit", async () => {
		rpc.servers.config.read_server_config_file
			.mockResolvedValueOnce("original: true")
			.mockResolvedValue("changed: true")
		const user = renderSettings()

		await user.click(screen.getByRole("button", { name: "Advanced configuration files" }))
		await user.click(await screen.findByRole("combobox", { name: "Select a configuration file" }))
		await user.click(await screen.findByRole("option", { name: "config/example.yml" }))
		const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
			name: "config/example.yml",
		})
		await user.clear(editor)
		await user.type(editor, "my-draft: true")
		const files = screen.getByRole("button", { name: "Advanced configuration files" })
		vi.useFakeTimers()
		try {
			fireEvent.click(files)
			act(() => {
				vi.runOnlyPendingTimers()
			})
		} finally {
			vi.useRealTimers()
		}
		expect(screen.queryByRole("textbox", { name: "config/example.yml" })).toBeNull()
		await user.click(files)
		expect(screen.getByRole("textbox", { name: "config/example.yml" })).toHaveProperty(
			"value",
			"my-draft: true",
		)
		await user.click(within(formFor(editor)).getByRole("button", { name: "Save Changes" }))

		expect((await screen.findByRole("alert")).textContent).toMatch(/file changed elsewhere/i)
		expect(editor.value).toBe("my-draft: true")
		expect(rpc.servers.config.write_server_config_file).not.toHaveBeenCalled()
	})

	it("keeps identity and properties read-only until the server is stopped", async () => {
		renderSettings("running")

		expect(screen.getByRole("textbox", { name: "Server name" })).toHaveProperty("disabled", true)
		expect(await screen.findByRole("textbox", { name: /max players/i })).toHaveProperty(
			"disabled",
			true,
		)
		expect(rpc.servers.update_server).not.toHaveBeenCalled()
	})
})
