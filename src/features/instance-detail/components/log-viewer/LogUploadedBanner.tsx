import { ExternalLink } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useLogViewer } from "@/features/instance-detail/components/log-viewer/LogViewerContext"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { cn } from "@/shared/lib/utils"
import { Button, buttonVariants } from "@/shared/ui/button"

const LogUploadedBanner = () => {
	const { t } = useTranslation()
	const { share } = useLogViewer()

	return (
		<AnimatedCollapse show={share.uploadedUrl !== null}>
			{share.bannerUrl ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-600/30 bg-emerald-500/12 px-4 py-2.5 text-xs">
					<span className="min-w-0 break-all text-emerald-700 dark:text-emerald-300">
						{share.bannerCopied
							? t("instanceDetail.logs.uploadedAndCopied")
							: t("instanceDetail.logs.uploaded", { defaultValue: "Log uploaded:" })}{" "}
						<span className="font-mono underline">{share.bannerUrl}</span>
					</span>
					<div className="flex shrink-0 items-center gap-2">
						<a
							href={share.bannerUrl}
							target="_blank"
							rel="noreferrer"
							className={cn(
								buttonVariants({ variant: "outline", size: "xs" }),
								"h-7 rounded-lg border-emerald-600/30 text-emerald-700 hover:bg-emerald-500/20 dark:border-emerald-500/30 dark:text-emerald-300",
							)}
						>
							<ExternalLink className="size-3" />
							<span>{t("common.open")}</span>
						</a>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={share.dismissUploadedUrl}
							className="h-7 rounded-lg"
						>
							{t("common.dismiss")}
						</Button>
					</div>
				</div>
			) : null}
		</AnimatedCollapse>
	)
}

export default LogUploadedBanner
