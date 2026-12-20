import { Link } from "@tanstack/react-router"
import { AlertTriangle, ArrowLeft, Loader2, PackageOpen } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ExportFormat, ExportReport } from "@/bindings"
import {
	useExportInstance,
	useInstanceExportPreview,
} from "@/features/instance-detail/api/instanceTransferApi"
import ExportContentSelectionCard from "@/features/instance-detail/components/export/ExportContentSelectionCard"
import ExportMetadataCard from "@/features/instance-detail/components/export/ExportMetadataCard"
import {
	computeSelectedBytes,
	type ExportMetadataValues,
	type FileSideOverride,
	formatExportBytes,
	getDefaultSelectedPaths,
	prepareExportEntries,
	toFileSideEntries,
} from "@/features/instance-detail/components/export/exportModel"
import ExportReportBanner from "@/features/instance-detail/components/export/ExportReportBanner"
import { useInstanceById, useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface InstanceExportPageProps {
	instanceId: string
}

const InstanceExportPage = ({ instanceId }: InstanceExportPageProps) => {
	const { t } = useTranslation()
	const { instance } = useInstanceById(instanceId)
	const isRunning = useIsInstanceRunning(instanceId)
	const isAndroid = isAndroidApp()
	const previewQuery = useInstanceExportPreview(instanceId, !isAndroid)
	const exportMutation = useExportInstance()

	const [format, setFormat] = useState<ExportFormat>("modrinth")
	const [nameOverride, setNameOverride] = useState<string | null>(null)
	const [versionOverride, setVersionOverride] = useState<string | null>(null)
	const [author, setAuthor] = useState("")
	const [summary, setSummary] = useState("")
	const [destinationPath, setDestinationPath] = useState("")
	const [selectedPathsOverride, setSelectedPathsOverride] = useState<Set<string> | null>(null)
	const [fileSides, setFileSides] = useState<Record<string, FileSideOverride>>({})
	const [report, setReport] = useState<ExportReport | null>(null)

	const entries = useMemo(() => {
		return previewQuery.data?.entries ?? []
	}, [previewQuery.data?.entries])

	const defaultSelectedPaths = useMemo(() => {
		return getDefaultSelectedPaths(entries)
	}, [entries])

	const preparedEntries = useMemo(() => {
		return prepareExportEntries(entries)
	}, [entries])

	const selectedPaths = selectedPathsOverride ?? defaultSelectedPaths

	const selectedBytes = useMemo(() => {
		return computeSelectedBytes(preparedEntries, selectedPaths)
	}, [preparedEntries, selectedPaths])

	const handleMetadataChange = useCallback((patch: Partial<ExportMetadataValues>) => {
		if (patch.name !== undefined) {
			setNameOverride(patch.name)
		}
		if (patch.version !== undefined) {
			setVersionOverride(patch.version)
		}
		if (patch.author !== undefined) {
			setAuthor(patch.author)
		}
		if (patch.summary !== undefined) {
			setSummary(patch.summary)
		}
		if (patch.destinationPath !== undefined) {
			setDestinationPath(patch.destinationPath)
		}
	}, [])

	if (!instance) {
		return null
	}

	if (isAndroid) {
		return (
			<div className="@container flex flex-col gap-4 pb-4">
				<div className="flex items-center justify-between gap-2">
					<Link
						to="/instances/$instanceId/settings"
						params={{ instanceId }}
						className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
					>
						<ArrowLeft className="size-3.5" />
						<span>{t("instanceDetail.backToSettings")}</span>
					</Link>
				</div>

				<section className="rounded-2xl border border-border bg-card p-4 text-xs text-muted-foreground @md:p-5">
					<h2 className="text-sm font-semibold text-foreground">{t("instanceExport.title")}</h2>
					<p className="mt-2">
						Exporting instance archives is not available on Android yet because app storage is
						private and no save picker is integrated.
					</p>
				</section>
			</div>
		)
	}

	const metadata: ExportMetadataValues = {
		name: nameOverride ?? previewQuery.data?.defaultName ?? "",
		version: versionOverride ?? previewQuery.data?.defaultVersion ?? "1.0.0",
		author,
		summary,
		destinationPath,
	}

	const handleExport = () => {
		const includedPaths = Array.from(selectedPaths)
		const sideEntries = toFileSideEntries(fileSides)

		exportMutation.mutate(
			{
				instanceId,
				options: {
					format,
					name: metadata.name.trim() || instance.name,
					version: metadata.version.trim() || "1.0.0",
					author: metadata.author.trim() || null,
					summary: metadata.summary.trim() || null,
					includedPaths,
					fileSides: sideEntries,
				},
				dest: metadata.destinationPath.trim() || null,
			},
			{
				onSuccess: (nextReport) => {
					setReport(nextReport)
					toast.success(t("instanceExport.successToast"), {
						description: nextReport.outputPath,
					})
				},
				onError: (err) => {
					toast.error(t("instanceExport.errorToast"), {
						description: String(err),
					})
				},
			},
		)
	}

	const isExportDisabled =
		isRunning || exportMutation.isPending || previewQuery.isLoading || selectedPaths.size === 0

	const exportButtonLabel = exportMutation.isPending
		? t("instanceExport.exporting")
		: t("instanceExport.exportButton")

	const exportButtonIcon = exportMutation.isPending ? (
		<Loader2 className="size-3.5 animate-spin" />
	) : (
		<PackageOpen className="size-3.5" />
	)

	return (
		<div className="@container flex flex-col gap-4 pb-4">
			<div className="flex items-center justify-between gap-2">
				<Link
					to="/instances/$instanceId/settings"
					params={{ instanceId }}
					className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
				>
					<ArrowLeft className="size-3.5" />
					<span>{t("instanceDetail.backToSettings")}</span>
				</Link>
			</div>

			<AnimatedCollapse show={isRunning}>
				<div className="flex items-center gap-2.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-300">
					<AlertTriangle className="size-4 shrink-0" />
					<span>{t("instanceExport.runningWarning")}</span>
				</div>
			</AnimatedCollapse>

			<ExportMetadataCard
				instanceName={instance.name}
				format={format}
				metadata={metadata}
				onFormatChange={setFormat}
				onMetadataChange={handleMetadataChange}
			/>

			<ExportContentSelectionCard
				instanceId={instanceId}
				format={format}
				selectedPaths={selectedPaths}
				onSelectedPathsChange={setSelectedPathsOverride}
				fileSides={fileSides}
				onFileSidesChange={setFileSides}
			/>

			<ExportReportBanner report={report} />

			<div className="ingot-glass-elevated sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-xs">
				<span className="font-medium text-foreground">
					{t("instanceExport.stickySummary", {
						count: selectedPaths.size,
						size: formatExportBytes(selectedBytes),
					})}
				</span>
				<Button
					type="button"
					size="sm"
					disabled={isExportDisabled}
					onClick={handleExport}
					className="h-8 rounded-xl text-xs"
				>
					{exportButtonIcon}
					<span>{exportButtonLabel}</span>
				</Button>
			</div>
		</div>
	)
}

export default InstanceExportPage
