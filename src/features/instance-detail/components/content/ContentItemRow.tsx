import { CheckSquare, Package, Square, Trash2 } from "lucide-react"
import { memo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstalledContent } from "@/bindings"
import {
	useDeleteContent,
	useSetContentEnabled,
} from "@/features/instance-detail/api/instanceContentApi"
import { useInstanceContentContext } from "@/features/instance-detail/components/content/InstanceContentContext"
import { useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatOriginKind } from "@/shared/i18n/domainLabels"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"
import { Switch } from "@/shared/ui/switch"

const SOURCE_BADGE_CLASS: Record<string, string> = {
	modrinth:
		"border-emerald-600/25 bg-emerald-500/12 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400",
	curseforge:
		"border-amber-600/25 bg-amber-500/12 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-400",
}

const isUnexpandedVersionPlaceholder = (value: string): boolean => {
	const trimmed = value.trim()
	if (trimmed.length === 0 || trimmed.includes("${")) {
		return true
	}
	return trimmed.length >= 3 && trimmed.startsWith("@") && trimmed.endsWith("@")
}

const getOriginVersionNumber = (origin: InstalledContent["origin"]): string | null => {
	if (origin.kind === "tracked") {
		return origin.versionNumber
	}
	if (origin.kind === "identified") {
		return origin.version_number
	}
	return null
}

const resolveDisplayVersion = (item: InstalledContent): string | null => {
	const rawMeta = item.metadata.version?.trim() ?? ""
	if (rawMeta.length > 0 && !isUnexpandedVersionPlaceholder(rawMeta)) {
		return rawMeta
	}
	const originVersion = getOriginVersionNumber(item.origin)?.trim() ?? ""
	if (originVersion.length > 0 && !isUnexpandedVersionPlaceholder(originVersion)) {
		return originVersion
	}
	return null
}

export interface PreparedContentItem {
	item: InstalledContent
	displayName: string
	cleanDescription: string
	authorsLabel: string
	formattedSize: string
	searchHaystack: string
}

interface ContentItemRowProps {
	prepared: PreparedContentItem
}

const ContentItemRowBase = ({ prepared }: ContentItemRowProps) => {
	const { t } = useTranslation()
	const { scope, list, selection, updates } = useInstanceContentContext()
	const isRunning = useIsInstanceRunning(scope.instanceId)
	const toggleMutation = useSetContentEnabled()
	const deleteMutation = useDeleteContent()

	const [isConfirmingDelete, setIsConfirmingDelete] = useState(false)
	const [prevCategory, setPrevCategory] = useState(scope.category)

	if (prevCategory !== scope.category) {
		setPrevCategory(scope.category)
		if (isConfirmingDelete) {
			setIsConfirmingDelete(false)
		}
	}

	const { item, displayName, cleanDescription, authorsLabel, formattedSize } = prepared
	const isSelected = selection.selectedFiles.has(item.fileName)
	const isDisabled = isRunning || list.isPlaceholderData
	const updateCandidate = updates.updateByFileName.get(item.fileName)
	const displayVersion = resolveDisplayVersion(item)
	const sourceBadgeClass = SOURCE_BADGE_CLASS[item.origin.kind]
	const showFileName = displayName !== item.fileName

	const handleToggleEnabled = (enabled: boolean) => {
		if (list.isPlaceholderData) {
			return
		}
		toggleMutation.mutate(
			{
				instanceId: scope.instanceId,
				category: scope.category,
				fileName: item.fileName,
				enabled,
			},
			{
				onSuccess: () => {
					selection.removeSelected(item.fileName)
				},
				onError: (err) => {
					toast.error(t("instanceDetail.content.toggleError"), {
						description: getApiErrorMessage(err, t("instanceDetail.content.toggleError")),
					})
				},
			},
		)
	}

	const handleConfirmDelete = () => {
		if (list.isPlaceholderData) {
			return
		}
		deleteMutation.mutate(
			{
				instanceId: scope.instanceId,
				category: scope.category,
				fileNames: [item.fileName],
			},
			{
				onSuccess: () => {
					setIsConfirmingDelete(false)
					selection.removeSelected(item.fileName)
				},
				onError: (err) => {
					toast.error(t("instanceDetail.content.deleteError"), {
						description: getApiErrorMessage(err, t("instanceDetail.content.deleteError")),
					})
				},
			},
		)
	}

	return (
		<div
			className={cn(
				"flex flex-col rounded-2xl border border-border bg-card transition-colors",
				item.state !== "enabled" && "opacity-65",
			)}
		>
			<div className="flex items-start justify-between gap-2.5 px-3 py-2.5 @lg:items-center @lg:gap-3 @lg:px-3.5">
				<div className="flex min-w-0 flex-1 items-start gap-2.5 @lg:gap-3">
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						onClick={() => {
							selection.toggleSelect(item.fileName)
						}}
						aria-label={t("instanceDetail.content.selectItem", {
							name: displayName,
						})}
						className="mt-0.5 size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground md:size-6"
					>
						{isSelected ? (
							<CheckSquare className="size-4 text-primary" />
						) : (
							<Square className="size-4" />
						)}
					</Button>

					<div className="hidden size-9 shrink-0 items-center justify-center rounded-xl bg-foreground/8 text-muted-foreground @sm:flex">
						<Package className="size-4" />
					</div>

					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-1.5 @lg:gap-2">
							<span className="truncate text-xs font-semibold text-foreground @md:text-sm">
								{displayName}
							</span>
							{displayVersion ? (
								<span className="rounded-md bg-foreground/8 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
									{displayVersion}
								</span>
							) : null}
							{sourceBadgeClass ? (
								<span
									className={cn(
										"rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
										sourceBadgeClass,
									)}
								>
									{formatOriginKind(item.origin.kind, t)}
								</span>
							) : null}
							{updateCandidate ? (
								<span className="rounded-md bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
									{t("instanceDetail.content.updateBadge", {
										version: updateCandidate.latestVersion,
									})}
								</span>
							) : null}
						</div>
						<div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
							{showFileName ? (
								<>
									<span className="max-w-full truncate">{item.fileName}</span>
									<span aria-hidden="true" className="shrink-0">
										•
									</span>
								</>
							) : null}
							<span className="shrink-0 font-mono text-[10.5px]">{formattedSize}</span>
							{authorsLabel.length > 0 ? (
								<>
									<span aria-hidden="true" className="shrink-0">
										•
									</span>
									<span className="max-w-full truncate">{authorsLabel}</span>
								</>
							) : null}
							{!sourceBadgeClass ? (
								<>
									<span aria-hidden="true" className="shrink-0">
										•
									</span>
									<span className="shrink-0">{formatOriginKind(item.origin.kind, t)}</span>
								</>
							) : null}
						</div>
						{cleanDescription ? (
							<p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
								{cleanDescription}
							</p>
						) : null}
					</div>
				</div>

				<div className="flex shrink-0 items-center gap-1.5 @lg:gap-2">
					<Switch
						checked={item.state === "enabled"}
						disabled={isDisabled || toggleMutation.isPending}
						onCheckedChange={handleToggleEnabled}
						aria-label={t("instanceDetail.content.toggleItem", {
							name: displayName,
						})}
					/>

					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						disabled={isDisabled || deleteMutation.isPending}
						onClick={() => {
							setIsConfirmingDelete((prev) => {
								return !prev
							})
						}}
						aria-label={t("instanceDetail.content.deleteItem", {
							name: displayName,
						})}
						className={cn(
							"size-7 rounded-lg text-muted-foreground hover:bg-destructive/15 hover:text-destructive md:size-6",
							isConfirmingDelete && "bg-destructive/15 text-destructive",
						)}
					>
						<Trash2 className="size-4" />
					</Button>
				</div>
			</div>

			<AnimatedCollapse
				show={isConfirmingDelete}
				innerClassName="border-t border-destructive/25 bg-destructive/8 px-3 py-2 @lg:px-3.5"
			>
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
					<span className="font-medium text-destructive">
						{t("instanceDetail.content.confirmDeleteItem", {
							name: displayName,
						})}
					</span>
					<div className="flex items-center gap-1.5">
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => {
								setIsConfirmingDelete(false)
							}}
							className="h-7 rounded-lg px-2.5 text-xs"
						>
							{t("common.cancel")}
						</Button>
						<Button
							type="button"
							variant="destructive"
							size="xs"
							disabled={deleteMutation.isPending}
							onClick={handleConfirmDelete}
							className="h-7 rounded-lg px-2.5 text-xs"
						>
							{t("common.delete")}
						</Button>
					</div>
				</div>
			</AnimatedCollapse>
		</div>
	)
}

ContentItemRowBase.displayName = "ContentItemRow"

const ContentItemRow = memo(ContentItemRowBase)

export default ContentItemRow
