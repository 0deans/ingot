import { ArrowUpCircle, CheckSquare, FileArchive, Package, Square, Trash2 } from "lucide-react"
import { memo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstalledContent, ProviderSource } from "@/bindings"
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
import FileName from "@/shared/ui/file-name"
import { toast } from "@/shared/ui/sonner"
import { Switch } from "@/shared/ui/switch"

const SOURCE_BADGE_CLASS: Record<ProviderSource, string> = {
	modrinth:
		"border-emerald-600/25 bg-emerald-500/12 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400",
	curseForge:
		"border-amber-600/25 bg-amber-500/12 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-400",
}

const UNKNOWN_ORIGIN_BADGE_CLASS = "border-border/75 bg-foreground/4 text-muted-foreground"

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

const getOriginSource = (origin: InstalledContent["origin"]): ProviderSource | null => {
	if (origin.kind === "tracked" || origin.kind === "identified") {
		return origin.source
	}
	return null
}

const resolveContentIconUrl = (item: InstalledContent): string | null => {
	const localIcon = item.metadata.iconDataUrl?.trim() ?? ""
	if (localIcon.length > 0) {
		return localIcon
	}
	if (item.origin.kind === "tracked") {
		const trackedIcon = item.origin.iconUrl?.trim() ?? ""
		if (trackedIcon.length > 0) {
			return trackedIcon
		}
		return null
	}
	if (item.origin.kind === "identified") {
		const identifiedIcon = item.origin.icon_url?.trim() ?? ""
		if (identifiedIcon.length > 0) {
			return identifiedIcon
		}
		return null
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
	const [failedIconUrl, setFailedIconUrl] = useState<string | null>(null)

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
	const updateBadgeLabel = updateCandidate
		? t("instanceDetail.content.updateBadge", {
				version: updateCandidate.latestVersion,
			})
		: null
	const displayVersion = resolveDisplayVersion(item)
	const originSource = getOriginSource(item.origin)
	const originBadgeClass = originSource
		? SOURCE_BADGE_CLASS[originSource]
		: UNKNOWN_ORIGIN_BADGE_CLASS
	const originLabel = formatOriginKind(item.origin.kind, t)
	const showFileName = displayName !== item.fileName
	const resolvedIconUrl = resolveContentIconUrl(item)
	const iconUrl = resolvedIconUrl && resolvedIconUrl !== failedIconUrl ? resolvedIconUrl : null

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
				"flex flex-col overflow-hidden rounded-2xl border bg-card transition-colors",
				isSelected ? "border-primary/45 bg-primary/4" : "border-border hover:border-foreground/15",
				item.state !== "enabled" && "opacity-65",
			)}
		>
			<div className="flex flex-col gap-1.5 px-3 py-2 @lg:gap-2 @lg:px-3.5 @lg:py-2.5">
				<div className="flex min-w-0 items-center justify-between gap-2 @md:gap-2.5">
					<div className="flex min-w-0 flex-1 items-center gap-2 @md:gap-2.5">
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
							className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground md:size-6"
						>
							{isSelected ? (
								<CheckSquare className="size-4 text-primary" />
							) : (
								<Square className="size-4" />
							)}
						</Button>

						<div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/80 bg-foreground/5 text-muted-foreground shadow-xs @md:size-9 @md:rounded-xl">
							{iconUrl ? (
								<img
									src={iconUrl}
									alt=""
									loading="lazy"
									onError={() => {
										setFailedIconUrl(iconUrl)
									}}
									className="size-full object-cover"
								/>
							) : (
								<Package className="size-4" />
							)}
						</div>

						<div className="min-w-0 flex-1">
							<span
								title={displayName}
								className="block truncate text-[13px] leading-snug font-semibold tracking-[-0.01em] text-foreground @md:text-sm"
							>
								{displayName}
							</span>
							{authorsLabel.length > 0 ? (
								<span
									title={authorsLabel}
									className="mt-0.5 block truncate text-[11px] leading-tight text-muted-foreground"
								>
									{authorsLabel}
								</span>
							) : null}
						</div>
					</div>

					<div className="flex shrink-0 items-center gap-1.5">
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

				{cleanDescription ? (
					<p
						title={cleanDescription}
						className="line-clamp-2 text-xs leading-snug text-foreground/80 @md:leading-normal"
					>
						{cleanDescription}
					</p>
				) : null}
			</div>

			<div
				className={cn(
					"flex min-w-0 border-t border-border/55 bg-foreground/2.5 px-3 py-1.5 @lg:px-3.5 @lg:py-2",
					showFileName
						? "flex-col gap-1 @xl:flex-row @xl:items-center @xl:gap-2"
						: "items-center justify-between gap-2",
				)}
			>
				<div
					className={cn(
						"flex min-w-0 items-center gap-1.5",
						showFileName ? "shrink-0 @xl:max-w-[58%]" : "flex-1",
					)}
				>
					{displayVersion ? (
						<span
							title={displayVersion}
							className="inline-flex min-w-0 shrink items-center rounded-md border border-border/75 bg-background/70 px-1.5 py-0.5 font-mono text-[10.5px] leading-tight font-medium text-foreground/85 @xl:max-w-44"
						>
							<span className="truncate">{displayVersion}</span>
						</span>
					) : null}

					{updateBadgeLabel ? (
						<span
							title={updateBadgeLabel}
							className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/14 px-1.5 py-0.5 text-[10px] leading-tight font-semibold whitespace-nowrap text-primary"
						>
							<ArrowUpCircle className="size-3 shrink-0" />
							<span>{updateBadgeLabel}</span>
						</span>
					) : null}

					<span
						title={originLabel}
						className={cn(
							"inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] leading-tight font-medium whitespace-nowrap",
							originBadgeClass,
						)}
					>
						{originSource ? (
							<span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
						) : null}
						<span>{originLabel}</span>
					</span>
				</div>

				{showFileName ? (
					<div className="flex min-w-0 flex-1 items-center gap-2">
						<span
							title={item.fileName}
							className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground/65"
						>
							<FileArchive aria-hidden="true" className="size-3 shrink-0 opacity-70" />
							<FileName name={item.fileName} />
						</span>

						<span className="shrink-0 font-mono text-[10.5px] whitespace-nowrap text-muted-foreground/85 tabular-nums">
							{formattedSize}
						</span>
					</div>
				) : (
					<span className="shrink-0 font-mono text-[10.5px] whitespace-nowrap text-muted-foreground/85 tabular-nums">
						{formattedSize}
					</span>
				)}
			</div>

			<AnimatedCollapse
				show={isConfirmingDelete}
				innerClassName="border-t border-destructive/25 bg-destructive/8 px-3 py-2 @lg:px-3.5"
			>
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
					<span className="min-w-0 font-medium wrap-break-word text-destructive">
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
