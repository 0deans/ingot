import { Archive, FolderOpen, LoaderCircle } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import {
	useImportServer,
	useImportServerUploadChunk,
} from "@/features/servers/api/serverTransferAndTunnelApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatBytes } from "@/shared/lib/formatBytes"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface ServerImportFormProps {
	onCancel: () => void
	onImported: (server: ServerConfig) => void
}

const chunkBytes = 512 * 1024

const readChunk = (chunk: Blob): Promise<string> => {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onerror = () => {
			reject(reader.error ?? new Error("Could not read archive chunk."))
		}
		reader.onload = () => {
			if (typeof reader.result !== "string") {
				reject(new Error("Invalid archive chunk."))
				return
			}
			const separator = reader.result.indexOf(",")
			if (separator < 0) {
				reject(new Error("Invalid archive encoding."))
				return
			}
			resolve(reader.result.slice(separator + 1))
		}
		reader.readAsDataURL(chunk)
	})
}

const ServerImportForm = ({ onCancel, onImported }: ServerImportFormProps) => {
	const { t } = useTranslation()
	const fileId = useId()
	const upload = useImportServerUploadChunk()
	const importServer = useImportServer()

	const inFlight = useRef(false)
	const fileInput = useRef<HTMLInputElement>(null)
	const sessionRef = useRef<AbortController | null>(null)
	const uploadRef = useRef<{ id: string; uploaded: boolean } | undefined>(undefined)

	const [archive, setArchive] = useState<File>()
	const [progress, setProgress] = useState<number>()
	const [error, setError] = useState<string>()
	const pending = progress !== undefined

	useEffect(() => {
		const session = new AbortController()
		sessionRef.current = session
		return () => {
			session.abort()
		}
	}, [])

	const submit = async () => {
		const session = sessionRef.current
		if (!archive || archive.size === 0 || inFlight.current || !session || session.signal.aborted) {
			return
		}

		inFlight.current = true
		setError(undefined)
		const transfer = uploadRef.current ?? { id: crypto.randomUUID(), uploaded: false }
		uploadRef.current = transfer
		setProgress(transfer.uploaded ? 100 : 0)
		try {
			for (
				let offset = transfer.uploaded ? archive.size : 0;
				offset < archive.size;
				offset += chunkBytes
			) {
				const end = Math.min(offset + chunkBytes, archive.size)
				const dataBase64 = await readChunk(archive.slice(offset, end))
				if (session.signal.aborted) {
					return
				}
				await upload.mutateAsync({ uploadId: transfer.id, dataBase64, first: offset === 0 })
				if (session.signal.aborted) {
					return
				}
				setProgress(Math.floor((end / archive.size) * 100))
			}
			transfer.uploaded = true
			const result = await importServer.mutateAsync(transfer.id)
			if (session.signal.aborted) {
				return
			}
			for (const warning of result.warnings) {
				toast.warning(warning)
			}
			onImported(result.server)
		} catch (failure: unknown) {
			if (session.signal.aborted) {
				return
			}
			setError(
				getApiErrorMessage(
					failure,
					t("servers.import.failed", { defaultValue: "Could not import the server archive." }),
				),
			)
		} finally {
			inFlight.current = false
			if (!session.signal.aborted) {
				setProgress(undefined)
			}
		}
	}

	return (
		<form
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault()
				void submit()
			}}
		>
			<div className="grid min-w-0 gap-3 rounded-xl border border-border bg-background/40 p-4">
				<div className="flex min-w-0 flex-wrap items-center gap-3">
					<span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-card text-primary">
						<Archive aria-hidden="true" className="size-4" />
					</span>
					<div className="min-w-0 flex-1 basis-36">
						<h2 className="text-sm font-semibold wrap-anywhere">
							{archive?.name ??
								t("servers.import.title", { defaultValue: "Import server archive" })}
						</h2>
						<p className="text-xs text-muted-foreground">
							{archive
								? formatBytes(archive.size)
								: t("servers.import.archive", { defaultValue: "Ingot export (.zip)" })}
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						disabled={pending}
						onClick={() => {
							fileInput.current?.click()
						}}
						className="pointer-coarse:min-h-11"
					>
						<FolderOpen aria-hidden="true" />
						{archive
							? t("servers.import.changeArchive", { defaultValue: "Change file" })
							: t("servers.import.chooseArchive", { defaultValue: "Choose ZIP" })}
					</Button>
				</div>
				<input
					id={fileId}
					ref={fileInput}
					type="file"
					aria-label={t("servers.import.archive", { defaultValue: "Ingot export (.zip)" })}
					accept=".zip,application/zip"
					disabled={pending}
					className="hidden"
					onChange={(event) => {
						uploadRef.current = undefined
						setArchive(event.currentTarget.files?.[0])
						setError(undefined)
					}}
				/>
				<AnimatedCollapse show={Boolean(error)}>
					<p role="alert" className="text-xs text-destructive">
						{error}
					</p>
				</AnimatedCollapse>
			</div>
			<AnimatedCollapse show={pending}>
				<div className="grid gap-1.5">
					<p role="status" className="text-xs text-muted-foreground">
						{progress === 100
							? t("servers.import.installing", { defaultValue: "Importing archive…" })
							: t("servers.import.reading", { defaultValue: "Preparing archive…" })}
					</p>
					<progress
						className="h-2 w-full accent-primary"
						max={100}
						value={progress}
						aria-label={t("servers.import.progress", { defaultValue: "Import progress" })}
					/>
				</div>
			</AnimatedCollapse>
			<div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
				<Button
					type="button"
					variant="outline"
					disabled={pending}
					onClick={onCancel}
					className="pointer-coarse:min-h-11"
				>
					{t("common.cancel")}
				</Button>
				<Button
					type="submit"
					disabled={pending || !archive || archive.size === 0}
					className="pointer-coarse:min-h-11"
				>
					{pending && <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />}
					{t("servers.import.action", { defaultValue: "Import server" })}
				</Button>
			</div>
		</form>
	)
}

export default ServerImportForm
