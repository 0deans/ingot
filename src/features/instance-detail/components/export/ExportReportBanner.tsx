import { CheckCircle2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ExportReport } from "@/bindings"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"

interface ExportReportBannerProps {
	report: ExportReport | null
}

const ExportReportBanner = ({ report }: ExportReportBannerProps) => {
	const { t } = useTranslation()

	return (
		<AnimatedCollapse show={Boolean(report)}>
			{report ? (
				<section className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 text-xs text-emerald-700 dark:text-emerald-200">
					<div className="flex items-center gap-2 font-semibold">
						<CheckCircle2 className="size-4" />
						<span>{t("instanceExport.completeTitle")}</span>
					</div>
					<p className="mt-1 font-mono text-[11px] break-all">{report.outputPath}</p>
					<p className="mt-1">
						{t(
							"instanceExport.completeStats",
							{
								total: report.totalFiles,
								resolved: report.resolvedFiles,
								embedded: report.embeddedFiles,
							},
						)}
					</p>
				</section>
			) : null}
		</AnimatedCollapse>
	)
}

export default ExportReportBanner
