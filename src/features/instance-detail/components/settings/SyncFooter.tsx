import {
	ChevronDown,
	Download,
	Grid2x2,
	Layers,
	Server,
	ShieldAlert,
	SlidersHorizontal,
	Terminal,
	Upload,
} from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
	useExportInstanceCategoryToShared,
	usePullInstanceSync,
	usePushInstanceSync,
	useResolveSyncConflict,
	useSharedSyncStatus,
	useSyncConflict,
} from "@/features/instance-detail/api/instanceSyncApi"
import { formatRelativeTimestamp } from "@/features/play/instanceModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface SyncFooterProps {
	instanceId: string
	disabled: boolean
}

const SYNC_CATEGORY_KEYS = [
	{
		key: "options",
		labelKey: "instanceSettings.sync.categories.options",
		icon: SlidersHorizontal,
	},
	{ key: "servers", labelKey: "instanceSettings.sync.categories.servers", icon: Server },
	{
		key: "resource_packs",
		labelKey: "instanceSettings.sync.categories.resourcePacks",
		icon: Layers,
	},
	{
		key: "command_history",
		labelKey: "instanceSettings.sync.categories.commandHistory",
		icon: Terminal,
	},
	{
		key: "creative_hotbars",
		labelKey: "instanceSettings.sync.categories.creativeHotbars",
		icon: Grid2x2,
	},
] as const

const SyncFooter = ({ instanceId, disabled }: SyncFooterProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const sharedStatusQuery = useSharedSyncStatus()
	const conflictQuery = useSyncConflict(instanceId)
	const pushSyncMutation = usePushInstanceSync()
	const pullSyncMutation = usePullInstanceSync()
	const resolveConflictMutation = useResolveSyncConflict()
	const exportCategoryMutation = useExportInstanceCategoryToShared()

	const [showAdvanced, setShowAdvanced] = useState(false)

	const sharedStatus = sharedStatusQuery.data
	const conflict = conflictQuery.data

	return (
		<div className="mt-4 flex flex-col gap-3 border-t border-border/60 pt-4">
			{conflict ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs">
					<div className="flex min-w-0 items-center gap-2 text-amber-700 dark:text-amber-300">
						<ShieldAlert className="size-4 shrink-0" />
						<span className="font-medium">{t("instanceSettings.sync.conflictNotice")}</span>
					</div>
					<div className="flex flex-wrap items-center gap-1.5">
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={disabled || resolveConflictMutation.isPending}
							onClick={() => {
								resolveConflictMutation.mutate(
									{ instanceId, resolution: "use_local" },
									{
										onSuccess: () => {
											toast.success(t("instanceSettings.sync.resolvedLocal"))
										},
										onError: (err) => {
											toast.error(t("instanceSettings.sync.resolveError"), {
												description: getApiErrorMessage(
													err,
													t("instanceSettings.sync.resolveError"),
												),
											})
										},
									},
								)
							}}
							className="h-7 rounded-lg text-xs"
						>
							{t("play.syncConflict.useLocal")}
						</Button>
						<Button
							type="button"
							size="xs"
							disabled={disabled || resolveConflictMutation.isPending}
							onClick={() => {
								resolveConflictMutation.mutate(
									{ instanceId, resolution: "use_shared" },
									{
										onSuccess: () => {
											toast.success(t("instanceSettings.sync.resolvedShared"))
										},
										onError: (err) => {
											toast.error(t("instanceSettings.sync.resolveError"), {
												description: getApiErrorMessage(
													err,
													t("instanceSettings.sync.resolveError"),
												),
											})
										},
									},
								)
							}}
							className="h-7 rounded-lg text-xs"
						>
							{t("play.syncConflict.useShared")}
						</Button>
					</div>
				</div>
			) : null}

			<div className="flex flex-wrap items-center justify-between gap-2.5">
				<div className="grid w-full grid-cols-1 gap-2 @sm:flex @sm:w-auto @sm:flex-wrap @sm:items-center">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={disabled || pushSyncMutation.isPending}
						onClick={() => {
							pushSyncMutation.mutate(instanceId, {
								onSuccess: () => {
									toast.success(t("instanceSettings.sync.pushedToast"))
								},
								onError: (err) => {
									toast.error(t("instanceSettings.sync.pushError"), {
										description: getApiErrorMessage(err, t("instanceSettings.sync.pushError")),
									})
								},
							})
						}}
						className="h-8 w-full rounded-xl text-xs @sm:w-auto"
					>
						<Upload className="size-3.5" />
						<span>{t("instanceSettings.sync.push")}</span>
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={disabled || pullSyncMutation.isPending}
						onClick={() => {
							pullSyncMutation.mutate(instanceId, {
								onSuccess: () => {
									toast.success(t("instanceSettings.sync.pulledToast"))
								},
								onError: (err) => {
									toast.error(t("instanceSettings.sync.pullError"), {
										description: getApiErrorMessage(err, t("instanceSettings.sync.pullError")),
									})
								},
							})
						}}
						className="h-8 w-full rounded-xl text-xs @sm:w-auto"
					>
						<Download className="size-3.5" />
						<span>{t("instanceSettings.sync.pull")}</span>
					</Button>
				</div>

				{sharedStatus?.lastSyncedTimestamp ? (
					<span className="text-[11px] text-muted-foreground">
						{t("instanceSettings.sync.lastSynced", {
							time: formatRelativeTimestamp(sharedStatus.lastSyncedTimestamp, undefined, t, locale),
						})}
					</span>
				) : null}
			</div>

			<div>
				<button
					type="button"
					onClick={() => {
						setShowAdvanced((prev) => {
							return !prev
						})
					}}
					className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-1 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
				>
					<span className="min-w-0">{t("instanceSettings.sync.advancedExport")}</span>
					<ChevronDown
						className={cn(
							"size-4 shrink-0 transition-transform duration-200",
							showAdvanced && "rotate-180",
						)}
					/>
				</button>

				<AnimatedCollapse show={showAdvanced} innerClassName="pt-2.5">
					<div className="flex flex-wrap gap-1.5">
						{SYNC_CATEGORY_KEYS.map((category) => {
							const Icon = category.icon
							const categoryLabel = t(category.labelKey)
							return (
								<Button
									key={category.key}
									type="button"
									variant="outline"
									size="xs"
									disabled={disabled || exportCategoryMutation.isPending}
									onClick={() => {
										exportCategoryMutation.mutate(
											{ instanceId, category: category.key },
											{
												onSuccess: () => {
													toast.success(
														t("instanceSettings.sync.exportedCategory", {
															label: categoryLabel,
														}),
													)
												},
												onError: (err) => {
													toast.error(t("instanceSettings.sync.exportError"), {
														description: getApiErrorMessage(
															err,
															t("instanceSettings.sync.exportError"),
														),
													})
												},
											},
										)
									}}
									className="h-7 rounded-lg border-border/80 bg-background/50 px-2.5 text-[11px] text-muted-foreground hover:text-foreground"
								>
									<Icon className="size-3 shrink-0" />
									<span>{categoryLabel}</span>
								</Button>
							)
						})}
					</div>
				</AnimatedCollapse>
			</div>
		</div>
	)
}

export default SyncFooter
