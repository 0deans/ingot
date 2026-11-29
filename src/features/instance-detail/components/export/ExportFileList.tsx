import { useVirtualizer } from "@tanstack/react-virtual"
import { AlertCircle, Check, Loader2, RefreshCw } from "lucide-react"
import { useDeferredValue, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ExportFormat } from "@/bindings"
import { useInstanceExportPreview } from "@/features/instance-detail/api/instanceTransferApi"
import {
	DEFAULT_FILE_SIDES,
	type FileSideOverride,
	formatExportBytes,
	getEnvSupportLabel,
	type PreparedExportEntry,
} from "@/features/instance-detail/components/export/exportModel"
import InstanceSearchInput from "@/features/instance-detail/components/InstanceSearchInput"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

interface ExportFileListProps {
	instanceId: string
	format: ExportFormat
	entries: PreparedExportEntry[]
	selectedPaths: ReadonlySet<string>
	fileSides: Readonly<Record<string, FileSideOverride>>
	onTogglePath: (path: string) => void
	onCycleSide: (path: string, target: "client" | "server") => void
}

const ExportFileList = ({
	instanceId,
	format,
	entries,
	selectedPaths,
	fileSides,
	onTogglePath,
	onCycleSide,
}: ExportFileListProps) => {
	const { t } = useTranslation()
	const previewQuery = useInstanceExportPreview(instanceId)

	const fileListParentRef = useRef<HTMLDivElement | null>(null)

	const [fileSearch, setFileSearch] = useState("")
	const deferredFileSearch = useDeferredValue(fileSearch)

	const filteredEntries = useMemo(() => {
		const normalizedSearch = deferredFileSearch.trim().toLowerCase()
		if (normalizedSearch.length === 0) {
			return entries
		}
		return entries.filter((item) => {
			return item.lowerPath.includes(normalizedSearch)
		})
	}, [deferredFileSearch, entries])

	const rowVirtualizer = useVirtualizer({
		count: filteredEntries.length,
		getScrollElement: () => {
			return fileListParentRef.current
		},
		getItemKey: (index) => {
			return filteredEntries[index]?.entry.path ?? index
		},
		estimateSize: () => {
			return format === "modrinth" ? 44 : 36
		},
		overscan: 12,
	})

	const { isLoading, isError, error } = previewQuery
	const errorMessage =
		error instanceof Error
			? error.message
			: t("instanceExport.scanError")
	const virtualItems = !isLoading && !isError ? rowVirtualizer.getVirtualItems() : []
	const totalSize = !isLoading && !isError ? rowVirtualizer.getTotalSize() : 0

	const renderFileListBody = () => {
		if (isLoading) {
			return (
				<div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					<span>{t("instanceExport.scanningFiles")}</span>
				</div>
			)
		}

		if (isError) {
			return (
				<div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
					<AlertCircle className="size-6 text-destructive" />
					<p className="text-xs text-destructive">{errorMessage}</p>
					<Button
						type="button"
						size="xs"
						variant="outline"
						onClick={() => {
							void previewQuery.refetch()
						}}
						className="h-7 rounded-lg text-xs"
					>
						<RefreshCw className="size-3" />
						<span>{t("common.retry")}</span>
					</Button>
				</div>
			)
		}

		if (filteredEntries.length === 0) {
			return (
				<div className="flex h-full items-center justify-center text-xs text-muted-foreground">
					{t("instanceExport.noMatchingFiles")}
				</div>
			)
		}

		return (
			<div
				style={{
					height: `${totalSize}px`,
					width: "100%",
					position: "relative",
				}}
			>
				{virtualItems.map((virtualRow) => {
					const prepared = filteredEntries[virtualRow.index]
					if (!prepared) {
						return null
					}

					const { entry, supportsSides } = prepared
					const isChecked = selectedPaths.has(entry.path)
					const sides = fileSides[entry.path] ?? DEFAULT_FILE_SIDES
					const showSides = format === "modrinth" && supportsSides
					const checkboxClassName = cn(
						"flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
						isChecked
							? "border-primary bg-primary text-primary-foreground"
							: "border-border bg-background",
					)

					return (
						<div
							key={entry.path}
							data-index={virtualRow.index}
							ref={rowVirtualizer.measureElement}
							style={{
								position: "absolute",
								top: 0,
								left: 0,
								width: "100%",
								transform: `translateY(${virtualRow.start}px)`,
							}}
							className="flex flex-col gap-1.5 rounded-lg px-2 py-1.5 text-xs hover:bg-foreground/5 @sm:flex-row @sm:items-center @sm:justify-between @sm:gap-2"
						>
							<button
								type="button"
								onClick={() => {
									onTogglePath(entry.path)
								}}
								className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
							>
								<span className={checkboxClassName}>
									{isChecked ? <Check className="size-3 stroke-[2.5]" /> : null}
								</span>
								<span className="truncate font-mono text-[11px]">{entry.path}</span>
							</button>

							<div className="flex shrink-0 items-center justify-end gap-1.5 pl-6 @sm:pl-0">
								{showSides ? (
									<>
										<Button
											type="button"
											variant="outline"
											size="xs"
											title={t("instanceExport.clientEnvTooltip")}
											onClick={() => {
												onCycleSide(entry.path, "client")
											}}
											className="h-7 rounded-md px-1.5 text-[10px] text-muted-foreground hover:text-foreground md:h-6"
										>
											{t("instanceExport.clientEnvBadge", {
												support: getEnvSupportLabel(t, sides.client),
											})}
										</Button>
										<Button
											type="button"
											variant="outline"
											size="xs"
											title={t("instanceExport.serverEnvTooltip")}
											onClick={() => {
												onCycleSide(entry.path, "server")
											}}
											className="h-7 rounded-md px-1.5 text-[10px] text-muted-foreground hover:text-foreground md:h-6"
										>
											{t("instanceExport.serverEnvBadge", {
												support: getEnvSupportLabel(t, sides.server),
											})}
										</Button>
									</>
								) : null}
								<span className="w-14 text-right font-mono text-[10px] text-muted-foreground tabular-nums">
									{formatExportBytes(entry.sizeBytes)}
								</span>
							</div>
						</div>
					)
				})}
			</div>
		)
	}

	return (
		<div className="mt-4 flex flex-col gap-2">
			<InstanceSearchInput
				value={fileSearch}
				onChange={setFileSearch}
				placeholder={t("instanceExport.filterFilesPlaceholder")}
			/>

			<div
				ref={fileListParentRef}
				className="custom-scrollbar h-72 overflow-y-auto rounded-xl border border-border bg-background/60 p-2"
			>
				{renderFileListBody()}
			</div>
		</div>
	)
}

export default ExportFileList
