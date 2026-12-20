import { Archive, CopyPlus, Download, LoaderCircle } from "lucide-react"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ExportMode, ServerConfig } from "@/bindings"
import {
	useDuplicateServer,
	useExportServer,
} from "@/features/servers/api/serverTransferAndTunnelApi"
import SettingsSection from "@/features/servers/components/settings/SettingsSection"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { toast } from "@/shared/ui/sonner"

interface ServerTransferSettingsProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	onDuplicated: (server: ServerConfig) => void
}

const ServerTransferSettings = ({ server, status, onDuplicated }: ServerTransferSettingsProps) => {
	const { t } = useTranslation()
	const archive = useExportServer()
	const duplicate = useDuplicateServer()

	const nameId = useId()
	const [name, setName] = useState<string>()
	const copyName =
		name ??
		t("servers.transfer.defaultCopyName", {
			defaultValue: "{{name}} copy",
			name: server.name,
		})
	const stopped = status === "stopped"
	const pending = archive.isPending || duplicate.isPending
	const exports = [
		{
			mode: "configs",
			label: t("servers.transfer.configs", { defaultValue: "Export configuration" }),
			description: t("servers.transfer.configsDescription", {
				defaultValue: "Settings, access lists, and icon.",
			}),
		},
		{
			mode: "full",
			label: t("servers.transfer.full", { defaultValue: "Export full archive" }),
			description: t("servers.transfer.fullDescription", {
				defaultValue: "Includes worlds and installed add-ons.",
			}),
		},
	] satisfies { mode: ExportMode; label: string; description: string }[]
	const exportArchive = (mode: ExportMode) => {
		if (!pending && (mode === "configs" || stopped)) {
			archive.mutate(
				{ serverId: server.id, mode, dest: null },
				{
					onSuccess: (exportedPath) => {
						if (!isAndroidApp() || !exportedPath) {
							return
						}
						const shareFile = window.IngotHost?.shareFile
						if (typeof shareFile !== "function") {
							return
						}
						const fileName = exportedPath.split(/[\\/]/).pop()
						const title = fileName && fileName.length > 0 ? fileName : `${server.name}.zip`
						try {
							shareFile(exportedPath, "application/zip", title)
						} catch (error: unknown) {
							toast.error(
								getApiErrorMessage(
									error,
									t("servers.transfer.failed", { defaultValue: "The transfer failed." }),
								),
							)
						}
					},
				},
			)
		}
	}

	return (
		<SettingsSection title={t("servers.transfer.title", { defaultValue: "Transfer" })}>
			<div className="grid min-w-0 gap-3 @3xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
				<div className="grid min-w-0 content-start gap-3 rounded-xl border border-border bg-background/35 p-3 @lg:p-4">
					<h4 className="flex items-center gap-2 text-sm font-medium">
						<Archive aria-hidden="true" className="size-4 text-muted-foreground" />
						{t("servers.transfer.exportTitle", { defaultValue: "Export" })}
					</h4>
					<div className="min-w-0 divide-y divide-border">
						{exports.map(({ mode, label, description }) => {
							const exporting = archive.isPending && archive.variables?.mode === mode
							const ExportIcon = exporting ? LoaderCircle : Download
							return (
								<div
									key={mode}
									className="grid min-w-0 justify-items-start gap-1.5 py-2.5 first:pt-0 last:pb-0"
								>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={pending || (mode === "full" && !stopped)}
										className="max-w-full whitespace-normal pointer-coarse:min-h-11"
										onClick={() => {
											exportArchive(mode)
										}}
									>
										<ExportIcon
											aria-hidden="true"
											className={exporting ? "motion-safe:animate-spin" : undefined}
										/>
										{exporting
											? t("servers.transfer.exporting", { defaultValue: "Exporting…" })
											: label}
									</Button>
									<p className="text-xs text-muted-foreground">{description}</p>
								</div>
							)
						})}
					</div>
					<AnimatedCollapse show={Boolean(archive.data)}>
						<p role="status" className="text-xs wrap-anywhere text-muted-foreground">
							{t("servers.transfer.savedArchive", {
								defaultValue: "Archive saved to {{path}}",
								path: archive.data,
							})}
						</p>
					</AnimatedCollapse>
					{archive.error && (
						<p role="alert" className="text-xs text-destructive">
							{getApiErrorMessage(
								archive.error,
								t("servers.transfer.failed", { defaultValue: "The transfer failed." }),
							)}
						</p>
					)}
				</div>
				<form
					className="grid min-w-0 content-start gap-3 rounded-xl border border-border bg-background/35 p-3 @lg:p-4"
					onSubmit={(event) => {
						event.preventDefault()
						const trimmed = copyName.trim()
						if (stopped && !pending && trimmed) {
							duplicate.mutate(
								{ serverId: server.id, name: trimmed, gameVersion: null, buildNumber: null },
								{
									onSuccess: (created) => {
										onDuplicated(created)
									},
								},
							)
						}
					}}
				>
					<h4 className="flex items-center gap-2 text-sm font-medium">
						<CopyPlus aria-hidden="true" className="size-4 text-muted-foreground" />
						{t("servers.transfer.copyTitle", { defaultValue: "Duplicate" })}
					</h4>
					<div className="grid min-w-0 gap-3">
						<div className="grid min-w-0 gap-1.5">
							<label htmlFor={nameId} className="text-xs font-medium">
								{t("servers.transfer.copyName", { defaultValue: "Copy name" })}
							</label>
							<Input
								id={nameId}
								value={copyName}
								disabled={!stopped || pending}
								onChange={(event) => {
									setName(event.currentTarget.value)
								}}
								className="min-w-0 pointer-coarse:min-h-11"
							/>
						</div>
						<Button
							type="submit"
							variant="outline"
							disabled={!stopped || pending || !copyName.trim()}
							className="max-w-full justify-self-start whitespace-normal pointer-coarse:min-h-11"
						>
							{duplicate.isPending && (
								<LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
							)}
							{duplicate.isPending
								? t("servers.transfer.duplicating", { defaultValue: "Duplicating…" })
								: t("servers.transfer.duplicate", { defaultValue: "Duplicate server" })}
						</Button>
					</div>
					{duplicate.error && (
						<p role="alert" className="text-xs text-destructive">
							{getApiErrorMessage(
								duplicate.error,
								t("servers.transfer.failed", { defaultValue: "The transfer failed." }),
							)}
						</p>
					)}
				</form>
			</div>
			{!stopped && (
				<p className="text-xs text-muted-foreground">
					{t("servers.transfer.stopFirst", {
						defaultValue: "Stop the server to duplicate it or export its worlds.",
					})}
				</p>
			)}
		</SettingsSection>
	)
}

export default ServerTransferSettings
