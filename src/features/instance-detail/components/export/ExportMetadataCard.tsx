import { ChevronDown, PackageOpen } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ExportFormat } from "@/bindings"
import type { ExportMetadataValues } from "@/features/instance-detail/components/export/exportModel"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Input } from "@/shared/ui/input"

interface ExportMetadataCardProps {
	instanceName: string
	format: ExportFormat
	metadata: ExportMetadataValues
	onFormatChange: (format: ExportFormat) => void
	onMetadataChange: (patch: Partial<ExportMetadataValues>) => void
}

const ExportMetadataCard = ({
	instanceName,
	format,
	metadata,
	onFormatChange,
	onMetadataChange,
}: ExportMetadataCardProps) => {
	const { t } = useTranslation()
	const isAndroid = isAndroidApp()

	const [showOptionalMeta, setShowOptionalMeta] = useState(false)

	const formatOptions = useMemo<SegmentedOption<ExportFormat>[]>(() => {
		return [
			{
				value: "modrinth",
				label: t("instanceExport.formats.modrinth"),
			},
			{
				value: "prism",
				label: t("instanceExport.formats.prism"),
			},
			{
				value: "curseForge",
				label: t("instanceExport.formats.curseForge"),
			},
		]
	}, [t])

	const subtitle = t("instanceExport.subtitle", { name: instanceName })

	const chevronClassName = cn(
		"size-4 shrink-0 transition-transform duration-200",
		showOptionalMeta && "rotate-180",
	)

	return (
		<section className="rounded-2xl border border-border bg-card p-4 @md:p-5">
			<div className="mb-4 min-w-0">
				<div className="flex min-w-0 items-center gap-2.5">
					<div className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-primary">
						<PackageOpen className="size-4" />
					</div>
					<h2 className="min-w-0 text-sm font-semibold text-foreground">
						{t("instanceExport.title")}
					</h2>
				</div>
				<p
					title={subtitle}
					className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground"
				>
					{subtitle}
				</p>
			</div>

			<div className="flex flex-col gap-4">
				<div>
					<span className="mb-1.5 block text-xs font-medium text-foreground">
						{t("instanceExport.formatLabel")}
					</span>
					<SegmentedControl
						layoutId="instance-export-format"
						value={format}
						onChange={onFormatChange}
						options={formatOptions}
					/>
				</div>

				<div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
					<div className="flex flex-col gap-1.5">
						<label htmlFor="export-pack-name" className="text-xs font-medium text-foreground">
							{t("instanceExport.packName")}
						</label>
						<Input
							id="export-pack-name"
							value={metadata.name}
							onChange={(event) => {
								onMetadataChange({ name: event.target.value })
							}}
							placeholder={instanceName}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<label htmlFor="export-pack-version" className="text-xs font-medium text-foreground">
							{t("instanceExport.version")}
						</label>
						<Input
							id="export-pack-version"
							value={metadata.version}
							onChange={(event) => {
								onMetadataChange({ version: event.target.value })
							}}
							placeholder="1.0.0"
						/>
					</div>
				</div>

				<div className="border-t border-border/60 pt-3">
					<button
						type="button"
						onClick={() => {
							setShowOptionalMeta((prev) => {
								return !prev
							})
						}}
						className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-1 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
					>
						<span>{t("instanceExport.optionalMetadata")}</span>
						<ChevronDown className={chevronClassName} />
					</button>

					<AnimatedCollapse show={showOptionalMeta} innerClassName="pt-3">
						<div className="flex flex-col gap-3">
							<div className={cn("grid grid-cols-1 gap-3", !isAndroid && "@lg:grid-cols-2")}>
								<div className="flex flex-col gap-1.5">
									<label htmlFor="export-author" className="text-xs font-medium text-foreground">
										{t("instanceExport.author")}
									</label>
									<Input
										id="export-author"
										value={metadata.author}
										onChange={(event) => {
											onMetadataChange({ author: event.target.value })
										}}
										placeholder={t("instanceExport.authorPlaceholder")}
									/>
								</div>
								{!isAndroid ? (
									<div className="flex flex-col gap-1.5">
										<label htmlFor="export-dest" className="text-xs font-medium text-foreground">
											{t("instanceExport.destPath")}
										</label>
										<Input
											id="export-dest"
											value={metadata.destinationPath}
											onChange={(event) => {
												onMetadataChange({ destinationPath: event.target.value })
											}}
											placeholder={t("instanceExport.destPlaceholder")}
										/>
									</div>
								) : null}
							</div>
							<div className="flex flex-col gap-1.5">
								<label htmlFor="export-summary" className="text-xs font-medium text-foreground">
									{t("instanceExport.summary")}
								</label>
								<Input
									id="export-summary"
									value={metadata.summary}
									onChange={(event) => {
										onMetadataChange({ summary: event.target.value })
									}}
									placeholder={t("instanceExport.summaryPlaceholder")}
								/>
							</div>
						</div>
					</AnimatedCollapse>
				</div>
			</div>
		</section>
	)
}

export default ExportMetadataCard
