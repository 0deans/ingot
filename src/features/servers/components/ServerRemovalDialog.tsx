import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { useDeleteServer } from "@/features/servers/api/serversApi"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"

interface ServerRemovalDialogProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	onClose: () => void
	onRemoved: () => void
}

const ServerRemovalDialog = ({ server, status, onClose, onRemoved }: ServerRemovalDialogProps) => {
	const { t } = useTranslation()
	const removal = useDeleteServer()

	const inFlight = useRef(false)
	const [deleteFiles, setDeleteFiles] = useState(false)

	const canRemove = status === "stopped" && !removal.isPending
	const close = () => {
		if (!inFlight.current) {
			onClose()
		}
	}

	const confirm = async () => {
		if (!canRemove || inFlight.current) {
			return
		}
		inFlight.current = true
		try {
			await removal.mutateAsync({ serverId: server.id, deleteFiles })
			onRemoved()
		} catch {
			// The mutation keeps the error available while the confirmation stays open.
		} finally {
			inFlight.current = false
		}
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					close()
				}
			}}
		>
			<DialogContent
				className="max-h-[calc(100dvh-var(--ingot-titlebar-height,0px)-2rem)]"
				showCloseButton={!removal.isPending}
			>
				<DialogHeader>
					<DialogTitle>
						{t("servers.removal.title", { name: server.name, defaultValue: "Remove {{name}}?" })}
					</DialogTitle>
					<DialogDescription>
						{t("servers.removal.description", {
							defaultValue:
								"This removes the server from Ingot. Its files and worlds are kept unless you choose to delete them.",
						})}
					</DialogDescription>
				</DialogHeader>
				<label className="flex min-h-11 items-start gap-2 rounded-lg border border-border p-3">
					<input
						type="checkbox"
						className="mt-0.5 size-4 shrink-0 accent-destructive"
						checked={deleteFiles}
						disabled={!canRemove}
						onChange={(event) => {
							setDeleteFiles(event.currentTarget.checked)
						}}
					/>
					<span>
						{t("servers.removal.deleteFiles", {
							defaultValue: "Permanently delete server files and worlds",
						})}
					</span>
				</label>
				{status !== "stopped" && (
					<p role="status">
						{t("servers.removal.stopFirst", {
							defaultValue: "The server must be stopped before removal.",
						})}
					</p>
				)}
				{removal.isError && (
					<p role="alert">
						{getApiErrorMessage(
							removal.error,
							t("servers.removal.failed", { defaultValue: "Could not remove the server." }),
						)}
					</p>
				)}
				<div className="flex flex-wrap justify-end gap-2">
					<Button type="button" variant="outline" onClick={close} disabled={removal.isPending}>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						variant="destructive"
						disabled={!canRemove}
						onClick={() => {
							void confirm()
						}}
					>
						{t("servers.removal.action", { defaultValue: "Remove server" })}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	)
}

export default ServerRemovalDialog
