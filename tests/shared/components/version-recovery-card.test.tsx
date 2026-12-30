import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { it, expect, vi } from "vitest"
import type { VersionTransactionStatus } from "@/bindings"
import VersionRecoveryCard, { type RecoveryAction } from "@/shared/components/VersionRecoveryCard"

const interrupted: VersionTransactionStatus = {
	phase: "rollbackFailed",
	isIncomplete: true,
	canRecover: true,
	error: "File locked",
	backup: {
		fromLoader: "fabric",
		fromGameVersion: "1.21",
		toLoader: "fabric",
		toGameVersion: "1.21.1",
		createdAt: 1,
		bytes: 512,
		worldsBackedUp: true,
	},
}

it.each(["instance", "server"] as const)(
	"protects the interrupted %s backup and confirms recovery",
	async (target) => {
		const onAction = vi
			.fn<(action: RecoveryAction) => Promise<void>>()
			.mockRejectedValueOnce(new Error("Locked"))
			.mockResolvedValue(undefined)
		render(
			<VersionRecoveryCard
				target={target}
				transaction={interrupted}
				stopped
				pending={false}
				onAction={onAction}
			/>,
		)
		expect(screen.queryByRole("button", { name: "More" })).toBeNull()
		fireEvent.click(screen.getByRole("button", { name: /Recover Interrupted Migration/i }))
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))
		expect(onAction).not.toHaveBeenCalled()
		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull()
		})
		fireEvent.click(screen.getByRole("button", { name: /Recover Interrupted Migration/i }))
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }))
		expect(await screen.findByRole("alert")).toBeTruthy()
		expect(onAction).toHaveBeenCalledWith("recover")
		fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull()
		})
	},
)

it("requires confirmation before discarding a completed backup", async () => {
	const onAction = vi.fn<(action: RecoveryAction) => Promise<void>>().mockResolvedValue(undefined)
	const transaction: VersionTransactionStatus = {
		...interrupted,
		phase: "committed",
		isIncomplete: false,
		canRecover: false,
		error: null,
	}
	render(
		<VersionRecoveryCard
			target="instance"
			transaction={transaction}
			stopped
			pending={false}
			onAction={onAction}
		/>,
	)
	expect(screen.getByRole("button", { name: "Undo Version Change" })).toBeTruthy()
	fireEvent.click(screen.getByRole("button", { name: "More" }))
	fireEvent.click(await screen.findByRole("menuitem", { name: "Discard Backup" }))
	expect(onAction).not.toHaveBeenCalled()
	fireEvent.click(await screen.findByRole("button", { name: "Confirm" }))
	expect(onAction).toHaveBeenCalledWith("discard")
})
