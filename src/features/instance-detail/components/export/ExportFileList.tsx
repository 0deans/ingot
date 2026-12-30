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
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import FileName from "@/shared/ui/file-name"
import SearchInput from "@/shared/ui/search-input"

interface SplitEntryPath {
	dirPath: string | null
	fileName: string
}

const splitEntryPath = (rawPath: string): SplitEntryPath => {
	const lastSlashIndex = Math.max(rawPath.lastIndexOf("/"), rawPath.lastIndexOf("\\"))
	if (lastSlashIndex < 0) {
		return { dirPath: null, fileName: rawPath }
	}
	return {
		dirPath: rawPath.slice(0, lastSlashIndex + 1),
		fileName: rawPath.slice(lastSlashIndex + 1),
	}
}

interface ExportFileListProps {
	instanceId: string
	format: ExportFormat
	entries: PreparedExportEntry[]
	selectedPaths: ReadonlySet<string>
	fileSides: Readonly<Record<string, FileSideOverride>>
	onTogglePath: (path: string) => void
	onCycleSide: (path: string, target: "client" | "server") => void
}

interface ExportSideControlsProps {
	path: string
	sides: FileSideOverride
	onCycleSide: ExportFileListProps["onCycleSide"]
}

const ExportSideControls = ({ path, sides, onCycleSide }: ExportSideControlsProps) => {
	const { t } = useTranslation()
	return (
		<div className="col-span-full row-start-2 grid min-w-0 grid-cols-2 gap-1.5 pl-6 @2xl:col-span-1 @2xl:row-start-auto @2xl:flex @2xl:pl-0">
			<Button
				type="button"
				variant="outline"
				size="xs"
				title={t("instanceExport.clientEnvTooltip")}
				onClick={() => {
					onCycleSide(path, "client")
				}}
				className="h-7 min-w-0 rounded-md px-1.5 text-[10px] text-muted-foreground hover:text-foreground md:h-6"
			>
				<span className="truncate">
					{t("instanceExport.clientEnvBadge", {
						support: getEnvSupportLabel(t, sides.client),
					})}
				</span>
			</Button>
			<Button
				type="button"
				variant="outline"
				size="xs"
				title={t("instanceExport.serverEnvTooltip")}
				onClick={() => {
					onCycleSide(path, "server")
				}}
				className="h-7 min-w-0 rounded-md px-1.5 text-[10px] text-muted-foreground hover:text-foreground md:h-6"
			>
				<span className="truncate">
					{t("instanceExport.serverEnvBadge", {
						support: getEnvSupportLabel(t, sides.server),
					})}
				</span>
			</Button>
		</div>
	)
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
			return format === "modrinth" ? 64 : 44
		},
		overscan: 12,
	})

	const { isLoading, isError, error } = previewQuery
	const errorMessage = error instanceof Error ? error.message : t("instanceExport.scanError")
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
					const { dirPath, fileName } = splitEntryPath(entry.path)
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
							className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 rounded-lg px-2 py-2 text-xs hover:bg-foreground/5 @2xl:grid-cols-[minmax(0,1fr)_auto_auto]"
						>
							<button
								type="button"
								onClick={() => {
									onTogglePath(entry.path)
								}}
								aria-label={entry.path}
								aria-pressed={isChecked}
								className="flex min-w-0 cursor-pointer items-center gap-2 text-left"
							>
								<span className={checkboxClassName}>
									{isChecked ? <Check className="size-3 stroke-[2.5]" /> : null}
								</span>
								<span
									title={entry.path}
									className="flex min-w-0 flex-1 flex-col @2xl:flex-row @2xl:items-baseline"
								>
									<FileName
										name={fileName}
										className="order-1 font-mono text-[11px] font-medium text-foreground @2xl:order-2"
									/>
									{dirPath !== null ? (
										<span className="order-2 min-w-0 truncate font-mono text-[10px] leading-tight text-muted-foreground @2xl:order-1 @2xl:max-w-[45%] @2xl:shrink-0 @2xl:text-[11px]">
											{dirPath}
										</span>
									) : null}
								</span>
							</button>

							{showSides ? (
								<ExportSideControls path={entry.path} sides={sides} onCycleSide={onCycleSide} />
							) : null}
							<span className="col-start-2 row-start-1 text-right font-mono text-[10px] whitespace-nowrap text-muted-foreground tabular-nums @2xl:col-start-3">
								{formatExportBytes(entry.sizeBytes)}
							</span>
						</div>
					)
				})}
			</div>
		)
	}

	return (
		<div className="mt-4 flex flex-col gap-2">
			<SearchInput
				value={fileSearch}
				onChange={setFileSearch}
				placeholder={t("instanceExport.filterFilesPlaceholder")}
			/>

			<div
				ref={fileListParentRef}
				className="custom-scrollbar scroll-fade-y-sm h-72 overflow-y-auto rounded-xl border border-border bg-background/60 p-2"
			>
				{renderFileListBody()}
			</div>
		</div>
	)
}

export default ExportFileList
