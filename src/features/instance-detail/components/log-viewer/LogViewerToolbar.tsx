import {
	ArrowDownToLine,
	Check,
	Copy,
	FileText,
	FolderOpen,
	Loader2,
	Maximize2,
	Minimize2,
	MoreVertical,
	Share2,
	Trash2,
	WrapText,
} from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import InstanceTabToolbar from "@/features/instance-detail/components/InstanceTabToolbar"
import {
	type LogLevelFilter,
	type LogSourceMode,
	parseSelectedFileValue,
} from "@/features/instance-detail/components/log-viewer/logModel"
import { useLogViewer } from "@/features/instance-detail/components/log-viewer/LogViewerContext"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import SearchInput from "@/shared/ui/search-input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

const TOOLBAR_TRANSITION: Transition = { duration: 0.16, ease: SMOOTH_EASE }

const LogViewerToolbar = () => {
	const { t } = useTranslation()
	const { source, filters, viewport, share } = useLogViewer()
	const isAndroid = isAndroidApp()

	const sourceOptions = useMemo<SegmentedOption<LogSourceMode>[]>(() => {
		return [
			{ value: "live", label: t("instanceDetail.logs.liveConsole") },
			{
				value: "files",
				label: t("instanceDetail.logs.logAndCrashFiles"),
			},
		]
	}, [t])

	const levelFilterOptions = useMemo<SegmentedOption<LogLevelFilter>[]>(() => {
		return [
			{ value: "ALL", label: t("common.all") },
			{
				value: "INFO",
				label: t("instanceDetail.logs.levels.info"),
				dotClass: "bg-foreground/45",
			},
			{
				value: "WARN",
				label: t("instanceDetail.logs.levels.warn"),
				dotClass: "bg-amber-500",
			},
			{
				value: "ERROR",
				label: t("instanceDetail.logs.levels.error"),
				dotClass: "bg-rose-500",
			},
		]
	}, [t])

	const selectedFile = source.selectedFile
	const selectedFileValue = selectedFile ? `${selectedFile.kind}:${selectedFile.fileName}` : ""
	const selectedFilePrefix =
		selectedFile?.kind === "crashReport"
			? t("instanceDetail.logs.crashPrefix")
			: t("instanceDetail.logs.logPrefix")
	const selectedFileLabel = selectedFile
		? t("common.bracketedLabel", {
				prefix: selectedFilePrefix,
				label: selectedFile.fileName,
			})
		: undefined

	const handleFileValueChange = (value: string | null) => {
		if (!value) {
			return
		}
		const parsed = parseSelectedFileValue(value)
		if (parsed) {
			source.setSelectedFile(parsed)
		}
	}

	const copyLabel = share.copied ? t("common.copied") : t("instanceDetail.logs.copyLog")
	const shareLabel = share.isUploading
		? t("instanceDetail.logs.uploading")
		: t("instanceDetail.logs.shareLog")

	return (
		<InstanceTabToolbar>
			<div className="flex flex-col gap-2.5 @2xl:flex-row @2xl:flex-wrap @2xl:items-center @2xl:justify-between">
				<SegmentedControl
					layoutId="live-log-source-mode"
					options={sourceOptions}
					value={source.mode}
					onChange={source.setMode}
					className="w-full @2xl:w-fit"
				/>

				<div className="grid w-full max-w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 @sm:flex @sm:flex-wrap @2xl:ml-auto @2xl:w-auto @2xl:justify-end">
					<Button
						type="button"
						variant="outline"
						size="sm"
						title={copyLabel}
						disabled={!source.hasContent}
						onClick={share.copyLogs}
						className="h-8 w-full min-w-0 rounded-xl px-2.5 text-xs @sm:w-auto @sm:flex-1 @2xl:flex-none"
					>
						{share.copied ? (
							<Check className="size-3.5 shrink-0 text-emerald-500" />
						) : (
							<Copy className="size-3.5 shrink-0" />
						)}
						<span className="truncate">{copyLabel}</span>
					</Button>

					<Button
						type="button"
						size="sm"
						title={shareLabel}
						disabled={share.isUploading || !source.hasContent}
						onClick={share.uploadPaste}
						className="h-8 w-full min-w-0 rounded-xl px-2.5 text-xs @sm:w-auto @sm:flex-1 @2xl:flex-none"
					>
						{share.isUploading ? (
							<Loader2 className="size-3.5 shrink-0 animate-spin" />
						) : (
							<Share2 className="size-3.5 shrink-0" />
						)}
						<span className="truncate">{shareLabel}</span>
					</Button>

					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									type="button"
									variant="outline"
									size="icon"
									aria-label={t("instanceDetail.logs.moreActionsAria")}
									className="size-8 shrink-0 rounded-xl"
								/>
							}
						>
							<MoreVertical className="size-3.5" />
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							sideOffset={6}
							className="w-max max-w-[min(22rem,var(--available-width))] min-w-52"
						>
							{!isAndroid ? (
								<DropdownMenuItem onClick={share.openLocation}>
									<FolderOpen className="size-3.5" />
									<span>
										{source.mode === "files" && source.activeFileName
											? t("instanceDetail.logs.revealFile")
											: t("instanceDetail.logs.openLogsFolder")}
									</span>
								</DropdownMenuItem>
							) : null}

							<DropdownMenuItem onClick={viewport.toggleWrapLines}>
								<WrapText className="size-3.5" />
								<span>
									{viewport.wrapLines
										? t("instanceDetail.logs.disableWrap")
										: t("instanceDetail.logs.enableWrap")}
								</span>
							</DropdownMenuItem>

							<DropdownMenuItem onClick={viewport.toggleExpanded}>
								{viewport.isExpanded ? (
									<Minimize2 className="size-3.5" />
								) : (
									<Maximize2 className="size-3.5" />
								)}
								<span>
									{viewport.isExpanded
										? t("instanceDetail.logs.compactHeight")
										: t("instanceDetail.logs.expandHeight")}
								</span>
							</DropdownMenuItem>

							{source.mode === "live" ? (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem variant="destructive" onClick={source.clearLogs}>
										<Trash2 className="size-3.5" />
										<span>{t("instanceDetail.logs.clearConsole")}</span>
									</DropdownMenuItem>
								</>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>

			<div className="flex flex-col gap-2 border-t border-border pt-2.5 @2xl:flex-row @2xl:items-center">
				<SearchInput
					value={filters.searchQuery}
					onChange={filters.setSearchQuery}
					placeholder={t("instanceDetail.logs.filterPlaceholder")}
					className="max-w-none flex-1"
				/>

				<SegmentedControl
					layoutId="live-log-level-filter"
					options={levelFilterOptions}
					value={filters.levelFilter}
					onChange={filters.setLevelFilter}
					size="sm"
					className="w-full max-w-full @2xl:w-fit [&>button]:min-w-fit [&>button]:flex-1 [&>button]:justify-center @2xl:[&>button]:flex-none"
				/>
			</div>

			<div className="border-t border-border/70 pt-2.5">
				<AnimatePresence mode="wait" initial={false}>
					{source.mode === "live" ? (
						<motion.div
							key="live-context-bar"
							initial={{ opacity: 0, y: 4 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: -4 }}
							transition={TOOLBAR_TRANSITION}
							className="flex h-8 items-center justify-between gap-2"
						>
							<div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
								<span
									className={cn(
										"size-2 shrink-0 rounded-full",
										source.isRunning ? "animate-pulse bg-emerald-500" : "bg-muted-foreground/45",
									)}
								/>
								<span className="truncate">
									{source.isRunning
										? t("instanceDetail.logs.streamingLive")
										: t("instanceDetail.logs.idleLive")}
								</span>
							</div>

							<Button
								type="button"
								variant={viewport.autoScroll ? "secondary" : "outline"}
								size="sm"
								onClick={viewport.toggleAutoScroll}
								className={cn(
									"h-8 shrink-0 rounded-xl text-xs",
									viewport.autoScroll &&
										"border-primary/30 bg-primary/15 text-primary hover:bg-primary/20",
								)}
							>
								<ArrowDownToLine className="size-3.5" />
								<span>{t("instanceDetail.logs.autoScroll")}</span>
							</Button>
						</motion.div>
					) : (
						<motion.div
							key="files-context-bar"
							initial={{ opacity: 0, y: 4 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: -4 }}
							transition={TOOLBAR_TRANSITION}
							className="flex h-8 items-center gap-2"
						>
							<FileText className="size-3.5 shrink-0 text-muted-foreground" />
							<Select
								value={selectedFileValue}
								onValueChange={handleFileValueChange}
								disabled={source.logFiles.length === 0 || source.isFilesListError}
							>
								<SelectTrigger
									size="sm"
									title={selectedFileLabel}
									className="h-8 min-w-0 flex-1 rounded-xl text-xs"
								>
									<SelectValue
										placeholder={t("instanceDetail.logs.noLogFiles")}
										className="min-w-0 flex-1 truncate text-left"
									>
										{selectedFileLabel !== undefined ? (
											<span className="min-w-0 truncate">{selectedFileLabel}</span>
										) : undefined}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{source.logFiles.map((file) => {
										const itemValue = `${file.kind}:${file.fileName}`
										const kindLabel =
											file.kind === "crashReport"
												? t("instanceDetail.logs.crashPrefix")
												: t("instanceDetail.logs.logPrefix")
										return (
											<SelectItem key={itemValue} value={itemValue}>
												[{kindLabel}] {file.fileName}
											</SelectItem>
										)
									})}
								</SelectContent>
							</Select>
						</motion.div>
					)}
				</AnimatePresence>
			</div>
		</InstanceTabToolbar>
	)
}

export default LogViewerToolbar
