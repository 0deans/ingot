import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ServerConfig } from "@/bindings"
import ServerCreationForm from "@/features/servers/components/ServerCreationForm"
import ServerImportForm from "@/features/servers/components/ServerImportForm"

const rpc = vi.hoisted(() => {
	return {
		servers: {
			create_server: vi.fn(),
			transfer: { import_upload_chunk: vi.fn(), import_server: vi.fn() },
		},
		versions: { get_available_server_core_versions: vi.fn() },
		settings: { get_system_memory: vi.fn() },
		bedrock: { get_bedrock_client_status: vi.fn() },
	}
})

vi.mock("@/shared/api/rpc", () => {
	return { rpc }
})

const server: ServerConfig = {
	id: "server-id",
	name: "Local SMP",
	core: "paper",
	gameVersion: "1.21.4",
	buildNumber: null,
	port: 25565,
	memoryMinMb: 2048,
	memoryMaxMb: 4096,
	icon: null,
	javaPath: null,
	jvmArgs: null,
	autoStart: false,
	sleepEnabled: true,
	idleTimeoutSeconds: 600,
	internalPort: 35565,
	playitEnabled: false,
	playitSecretKey: null,
	createdAt: 1,
	lastRunAt: null,
}

const renderCreator = (servers: readonly ServerConfig[] = []) => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	const onCreateServer = vi.fn()
	const onClose = vi.fn()
	const creator = render(
		<QueryClientProvider client={client}>
			<ServerCreationForm servers={servers} onCancel={onClose} onCreateServer={onCreateServer} />
		</QueryClientProvider>,
	)

	return { ...creator, onCreateServer, onClose }
}

const fillDraft = async () => {
	const user = userEvent.setup()
	await user.type(screen.getByRole("textbox", { name: "Server name" }), "  Local SMP  ")
	await user.click(screen.getByRole("checkbox", { name: "I agree to the Minecraft EULA." }))

	return user
}

beforeEach(() => {
	vi.resetAllMocks()
	rpc.bedrock.get_bedrock_client_status.mockResolvedValue({ platform: "windows" })
	rpc.versions.get_available_server_core_versions.mockResolvedValue(["1.21.4", "1.21"])
	rpc.settings.get_system_memory.mockResolvedValue({ totalMb: 8192 })
	rpc.servers.create_server.mockResolvedValue(server)
})

describe("local server creation", () => {
	it("waits for EULA acceptance and submits backend defaults for port selection", async () => {
		const { onCreateServer } = renderCreator()
		const user = userEvent.setup()
		await screen.findByRole("textbox", { name: "Port" })
		await user.type(screen.getByRole("textbox", { name: "Server name" }), "  Local SMP  ")
		await user.click(screen.getByRole("button", { name: "Create server" }))
		expect((await screen.findByRole("alert")).textContent).toContain("Accept the Minecraft EULA")
		expect(
			screen
				.getByRole("checkbox", { name: "I agree to the Minecraft EULA." })
				.getAttribute("aria-invalid"),
		).toBe("true")
		expect(rpc.servers.create_server).not.toHaveBeenCalled()

		await user.click(screen.getByRole("checkbox", { name: "I agree to the Minecraft EULA." }))
		await user.click(screen.getByRole("button", { name: "Create server" }))

		await waitFor(() => {
			expect(onCreateServer).toHaveBeenCalledWith(server)
		})
		expect(rpc.servers.create_server).toHaveBeenCalledExactlyOnceWith(
			"Local SMP",
			"paper",
			"1.21.4",
			null,
			null,
			2048,
			4096,
		)
	})

	it("validates the configured port and available JVM memory before delegating creation", async () => {
		renderCreator([server])
		const port = await screen.findByRole("textbox", { name: "Port" })
		const user = await fillDraft()
		await user.type(port, "65535")
		await user.click(screen.getByRole("button", { name: "Create server" }))
		expect((await screen.findByRole("alert")).textContent).toContain("1024 and 65534")

		await user.clear(port)
		await user.type(port, "25565")
		await user.click(screen.getByRole("button", { name: "Create server" }))
		expect((await screen.findByRole("alert")).textContent).toContain(
			"Another managed server uses this port",
		)

		await user.clear(port)
		const memory = screen.getByRole("textbox", { name: "Maximum JVM memory (MB)" })
		await user.type(memory, "8193")
		await user.click(screen.getByRole("button", { name: "Create server" }))
		expect((await screen.findByRole("alert")).textContent).toContain("8192 MB")
		expect(rpc.servers.create_server).not.toHaveBeenCalled()
	})

	it("blocks repeat submissions and keeps the draft after a backend rejection", async () => {
		const request = Promise.withResolvers<ServerConfig>()
		rpc.servers.create_server.mockReturnValueOnce(request.promise)
		const { onClose, onCreateServer } = renderCreator()
		await screen.findByRole("textbox", { name: "Port" })
		const user = await fillDraft()

		const form = screen.getByRole("form")
		fireEvent.submit(form)
		fireEvent.submit(form)
		const pending = await screen.findByRole("button", { name: "Creating server…" })
		expect(pending.hasAttribute("disabled")).toBe(true)
		await user.keyboard("{Escape}")
		expect(onClose).not.toHaveBeenCalled()
		expect(rpc.servers.create_server).toHaveBeenCalledTimes(1)

		await act(async () => {
			request.reject({
				kind: "conflict",
				message: "The configured internal port is already in use.",
			})
		})
		expect((await screen.findByRole("alert")).textContent).toContain(
			"The configured internal port is already in use.",
		)
		expect(screen.getByRole("textbox", { name: "Server name" }).getAttribute("value")).toBe(
			"  Local SMP  ",
		)
		expect(
			screen.getByRole("checkbox", { name: "I agree to the Minecraft EULA." }).matches(":checked"),
		).toBe(true)
		expect(onCreateServer).not.toHaveBeenCalled()

		await user.click(screen.getByRole("button", { name: "Create server" }))
		await waitFor(() => {
			expect(onCreateServer).toHaveBeenCalledWith(server)
		})
	})

	it("uses automatic port selection and a mobile JVM default on Android", async () => {
		rpc.bedrock.get_bedrock_client_status.mockResolvedValue({ platform: "android" })
		const { onCreateServer } = renderCreator()
		const user = await fillDraft()
		expect(screen.queryByRole("textbox", { name: "Port" })).toBeNull()
		await user.click(screen.getByRole("button", { name: "Create server" }))

		await waitFor(() => {
			expect(onCreateServer).toHaveBeenCalledWith(server)
		})
		expect(rpc.servers.create_server).toHaveBeenCalledExactlyOnceWith(
			"Local SMP",
			"paper",
			"1.21.4",
			null,
			null,
			1024,
			1024,
		)
	})
})

it("uploads an exported archive before opening the imported server", async () => {
	const client = new QueryClient()
	const onImported = vi.fn()
	rpc.servers.transfer.import_upload_chunk.mockResolvedValue(null)
	rpc.servers.transfer.import_server.mockResolvedValue({ server, warnings: [] })
	render(
		<QueryClientProvider client={client}>
			<ServerImportForm onCancel={vi.fn()} onImported={onImported} />
		</QueryClientProvider>,
	)

	const user = userEvent.setup()
	const archive = new File(["test archive"], "server.zip", { type: "application/zip" })
	await user.upload(screen.getByLabelText("Ingot export (.zip)"), archive)
	expect(screen.getByRole("heading", { name: "server.zip" })).toBeTruthy()
	expect(screen.getByRole("button", { name: "Change file" })).toBeTruthy()
	await user.click(screen.getByRole("button", { name: "Import server" }))
	await waitFor(() => {
		expect(onImported).toHaveBeenCalledWith(server)
	})
	const uploadId = rpc.servers.transfer.import_upload_chunk.mock.calls[0]?.[0]
	expect(rpc.servers.transfer.import_upload_chunk).toHaveBeenCalledWith(
		uploadId,
		btoa("test archive"),
		true,
	)
	expect(rpc.servers.transfer.import_server).toHaveBeenCalledWith(uploadId)
})
