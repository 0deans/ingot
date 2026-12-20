import { invoke } from "@tauri-apps/api/core"
import { FolderOpen, Loader2, Upload } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useInstances } from "@/features/play/api/instancesApi"
import { useImportWorld } from "@/features/worlds/api/worldsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { isAndroidApp, pickAndroidFile } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import { Input } from "@/shared/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { toast } from "@/shared/ui/sonner"

const resolveEffectiveInstanceId = (
	selectedInstanceId: string,
	defaultInstanceId: string | null,
	instances: ReadonlyArray<{ id: string }>,
): string => {
	if (selectedInstanceId.length > 0) {
		return selectedInstanceId
	}

	if (defaultInstanceId !== null) {
		const hasDefault = instances.some((item) => {
			return item.id === defaultInstanceId
		})
		if (hasDefault) {
			return defaultInstanceId
		}
	}

	return instances[0]?.id ?? ""
}

interface ImportWorldDialogProps {
	open: boolean
	defaultInstanceId: string | null
	onOpenChange: (open: boolean) => void
}

const ImportWorldDialog = ({ open, defaultInstanceId, onOpenChange }: ImportWorldDialogProps) => {
	const { t } = useTranslation()
	const { data: instances = [] } = useInstances()
	const importMutation = useImportWorld()
	const isAndroid = isAndroidApp()

	const [selectedInstanceId, setSelectedInstanceId] = useState<string>("")
	const [zipPath, setZipPath] = useState<string>("")
	const [pickedLabel, setPickedLabel] = useState<string>("")

	const effectiveInstanceId = resolveEffectiveInstanceId(
		selectedInstanceId,
		defaultInstanceId,
		instances,
	)

	const selectedInstance = instances.find((item) => {
		return item.id === effectiveInstanceId
	})
	const selectedInstanceLabel = selectedInstance
		? `${selectedInstance.name} (${selectedInstance.gameVersion})`
		: t("worlds.importDialog.instancePlaceholder")

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen) {
			setSelectedInstanceId("")
			setZipPath("")
			setPickedLabel("")
		}
		onOpenChange(nextOpen)
	}

	const handleBrowse = async () => {
		try {
			if (isAndroid) {
				const picked = await pickAndroidFile({
					mimeTypes: [
						"application/zip",
						"application/x-zip-compressed",
						"application/octet-stream",
					],
					extensions: ["zip"],
				})
				if (picked) {
					setZipPath(picked.path)
					setPickedLabel(picked.name)
				}
				return
			}
			const picked = await invoke<unknown>("plugin:dialog|open", {
				options: {
					multiple: false,
					directory: false,
					filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
				},
			})
			if (typeof picked === "string") {
				setZipPath(picked)
				setPickedLabel("")
			}
		} catch (err) {
			toast.error(t("worlds.importDialog.error"), {
				description: getApiErrorMessage(err, t("worlds.importDialog.error")),
			})
		}
	}

	const handleImport = () => {
		const trimmedPath = zipPath.trim()
		if (!effectiveInstanceId || trimmedPath.length === 0) {
			return
		}
		importMutation.mutate(
			{ instanceId: effectiveInstanceId, zipPath: trimmedPath },
			{
				onSuccess: () => {
					toast.success(t("worlds.importDialog.success"))
					handleOpenChange(false)
				},
				onError: (err) => {
					toast.error(t("worlds.importDialog.error"), {
						description: getApiErrorMessage(err, t("worlds.importDialog.error")),
					})
				},
			},
		)
	}

	const canSubmit =
		effectiveInstanceId.length > 0 && zipPath.trim().length > 0 && !importMutation.isPending

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("worlds.importDialog.title")}</DialogTitle>
					<DialogDescription>{t("worlds.importDialog.description")}</DialogDescription>
				</DialogHeader>

				{instances.length === 0 ? (
					<p className="rounded-xl border border-border bg-foreground/4 p-3 text-xs text-muted-foreground">
						{t("worlds.importDialog.noInstances")}
					</p>
				) : (
					<div className="flex min-w-0 flex-col gap-3.5 py-1">
						<div className="flex min-w-0 flex-col gap-1.5">
							<span className="text-xs font-medium text-foreground">
								{t("worlds.importDialog.instanceLabel")}
							</span>
							<Select
								value={effectiveInstanceId}
								onValueChange={(value) => {
									if (value !== null) {
										setSelectedInstanceId(value)
									}
								}}
							>
								<SelectTrigger className="h-9 w-full max-w-full min-w-0 overflow-hidden rounded-xl text-xs">
									<SelectValue className="min-w-0 flex-1 truncate text-left">
										{selectedInstanceLabel}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{instances.map((instance) => {
										return (
											<SelectItem key={instance.id} value={instance.id}>
												{instance.name} ({instance.gameVersion})
											</SelectItem>
										)
									})}
								</SelectContent>
							</Select>
						</div>

						<div className="flex min-w-0 flex-col gap-1.5">
							<span className="text-xs font-medium text-foreground">
								{t("worlds.importDialog.fileLabel")}
							</span>
							<div className="flex min-w-0 items-center gap-2">
								<Input
									type="text"
									value={isAndroid ? pickedLabel : zipPath}
									readOnly={isAndroid}
									onChange={(event) => {
										if (!isAndroid) {
											setZipPath(event.target.value)
										}
									}}
									placeholder={
										isAndroid
											? t("worlds.importDialog.browse", {
													defaultValue: "Choose a .zip world archive",
												})
											: t("worlds.importDialog.filePlaceholder")
									}
									className="h-9 min-w-0 flex-1 rounded-xl font-mono text-xs"
								/>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => {
										void handleBrowse()
									}}
									className="h-9 shrink-0 cursor-pointer rounded-xl px-3 text-xs"
								>
									<FolderOpen className="size-3.5 shrink-0" />
									<span>{t("worlds.importDialog.browse")}</span>
								</Button>
							</div>
						</div>
					</div>
				)}

				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							handleOpenChange(false)
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						size="sm"
						disabled={!canSubmit}
						onClick={handleImport}
						className="cursor-pointer rounded-xl text-xs"
					>
						{importMutation.isPending ? (
							<Loader2 className="size-3.5 shrink-0 animate-spin" />
						) : (
							<Upload className="size-3.5 shrink-0" />
						)}
						<span>
							{importMutation.isPending
								? t("worlds.importDialog.importing")
								: t("worlds.importDialog.submit")}
						</span>
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

export default ImportWorldDialog
