import { useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { ExportFormat } from "@/bindings"
import { useInstanceExportPreview } from "@/features/instance-detail/api/instanceTransferApi"
import ExportFileList from "@/features/instance-detail/components/export/ExportFileList"
import {
	computeSectionStats,
	computeSelectedBytes,
	cycleEnvSupport,
	DEFAULT_FILE_SIDES,
	EXPORT_SECTION_IDS,
	type ExportSectionId,
	type FileSideOverride,
	formatExportBytes,
	getSectionLabel,
	prepareExportEntries,
	toggleSectionPaths,
	toggleSinglePath,
} from "@/features/instance-detail/components/export/exportModel"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Switch } from "@/shared/ui/switch"

interface ExportContentSelectionCardProps {
	instanceId: string
	format: ExportFormat
	selectedPaths: ReadonlySet<string>
	onSelectedPathsChange: (next: Set<string>) => void
	fileSides: Readonly<Record<string, FileSideOverride>>
	onFileSidesChange: (next: Record<string, FileSideOverride>) => void
}

const ExportContentSelectionCard = ({
	instanceId,
	format,
	selectedPaths,
	onSelectedPathsChange,
	fileSides,
	onFileSidesChange,
}: ExportContentSelectionCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const previewQuery = useInstanceExportPreview(instanceId)

	const entries = useMemo(() => {
		return prepareExportEntries(previewQuery.data?.entries ?? [])
	}, [previewQuery.data?.entries])

	const sectionStats = useMemo(() => {
		return computeSectionStats(entries, selectedPaths)
	}, [entries, selectedPaths])

	const selectedBytes = useMemo(() => {
		return computeSelectedBytes(entries, selectedPaths)
	}, [entries, selectedPaths])

	const handleToggleSection = useCallback(
		(section: ExportSectionId, enabled: boolean) => {
			onSelectedPathsChange(toggleSectionPaths(selectedPaths, entries, section, enabled))
		},
		[entries, onSelectedPathsChange, selectedPaths],
	)

	const handleTogglePath = useCallback(
		(path: string) => {
			onSelectedPathsChange(toggleSinglePath(selectedPaths, path))
		},
		[onSelectedPathsChange, selectedPaths],
	)

	const handleCycleSide = useCallback(
		(path: string, target: "client" | "server") => {
			const current = fileSides[path] ?? DEFAULT_FILE_SIDES
			const nextValue = cycleEnvSupport(current[target])
			onFileSidesChange({
				...fileSides,
				[path]: {
					...current,
					[target]: nextValue,
				},
			})
		},
		[fileSides, onFileSidesChange],
	)

	return (
		<section className="rounded-2xl border border-border bg-card p-4 @md:p-5">
			<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
				<div>
					<h3 className="text-sm font-semibold text-foreground">
						{t("instanceExport.includedContent")}
					</h3>
					<p className="mt-0.5 text-xs text-muted-foreground">
						{t("instanceExport.includedContentDesc")}
					</p>
				</div>
				<span className="font-mono text-xs text-muted-foreground tabular-nums">
					{t("instanceExport.selectedSummary", {
						count: selectedPaths.size,
						size: formatExportBytes(selectedBytes),
					})}
				</span>
			</div>

			<div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2 @2xl:grid-cols-3">
				{EXPORT_SECTION_IDS.map((sectionId) => {
					const stats = sectionStats[sectionId]
					const isChecked = stats.selected > 0
					const isPartial = stats.selected > 0 && stats.selected < stats.total

					return (
						<label
							key={sectionId}
							className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-border bg-foreground/4 px-3 py-2.5 text-xs transition-colors hover:bg-foreground/6"
						>
							<div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
								<span className="font-medium text-foreground">{getSectionLabel(t, sectionId)}</span>
								<span className="font-mono text-[10.5px] whitespace-nowrap text-muted-foreground tabular-nums">
									{t("common.parenthesized", {
										label: "",
										detail: t("units.ratio", {
											current: formatNumber(stats.selected, locale),
											total: formatNumber(stats.total, locale),
										}),
									}).trim()}
								</span>
								{isPartial ? (
									<span className="text-[10px] whitespace-nowrap text-primary">
										{t("instanceExport.partial")}
									</span>
								) : null}
							</div>
							<Switch
								checked={isChecked}
								disabled={stats.total === 0}
								onCheckedChange={(checked) => {
									handleToggleSection(sectionId, checked)
								}}
							/>
						</label>
					)
				})}
			</div>

			<ExportFileList
				instanceId={instanceId}
				format={format}
				entries={entries}
				selectedPaths={selectedPaths}
				fileSides={fileSides}
				onTogglePath={handleTogglePath}
				onCycleSide={handleCycleSide}
			/>
		</section>
	)
}

export default ExportContentSelectionCard
