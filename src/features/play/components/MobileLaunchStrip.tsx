import { Link } from "@tanstack/react-router"
import type { TFunction } from "i18next"
import { Play, Square } from "lucide-react"
import type { CSSProperties } from "react"
import { useTranslation } from "react-i18next"
import {
	type SelectedLaunchTarget,
	useSelectedLaunchTarget,
} from "@/features/play/hooks/useSelectedLaunchTarget"
import { getColorTagDefinition } from "@/features/play/instanceModel"
import { useMemorySettings } from "@/features/settings/api/settingsApi"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"

interface LaunchStripViewModel {
	dotClassName: string | undefined
	dotStyle: CSSProperties | undefined
	title: string
	subtitle: string
	isRunning: boolean
	playLabel: string
}

const buildLaunchStripViewModel = (
	target: SelectedLaunchTarget,
	ramGb: number | undefined,
	t: TFunction,
	locale: string,
): LaunchStripViewModel => {
	if (target.kind === "bedrock") {
		const versionLabel =
			target.isInstalled && target.version
				? t("common.versionPrefixed", { version: target.version })
				: t("bedrock.notInstalled")

		let playLabel = t("common.install")
		if (target.isLaunching) {
			playLabel = t("common.launching")
		} else if (target.isInstalled) {
			playLabel = t("common.play")
		}

		return {
			dotClassName: "bg-emerald-500",
			dotStyle: undefined,
			title: t("bedrock.title"),
			subtitle: t("play.bedrock.mobileSubtitle", {
				engine: t("play.engines.bedrock"),
				version: versionLabel,
			}),
			isRunning: false,
			playLabel,
		}
	}

	const colorDef = getColorTagDefinition(target.instance.colorTag)
	const playLabel = target.isLaunching ? t("common.launching") : t("common.play")
	let subtitle = target.instance.gameVersion
	if (ramGb !== undefined) {
		subtitle = t("common.metaPair", {
			first: subtitle,
			second: t("shell.mobileRam", {
				ramGb: formatNumber(ramGb, locale, { maximumFractionDigits: 1 }),
			}),
		})
	}

	return {
		dotClassName: colorDef.isCustom ? undefined : colorDef.dotClass,
		dotStyle: colorDef.isCustom ? { backgroundColor: colorDef.hex } : undefined,
		title: target.instance.name,
		subtitle,
		isRunning: target.isRunning,
		playLabel,
	}
}

const MobileLaunchStrip = () => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const isAndroid = isAndroidApp()
	const { target, actions } = useSelectedLaunchTarget()
	const isAndroidHorizon =
		isAndroid && target?.kind === "java" && target.instance.loader === "horizon"
	const memorySettingsQuery = useMemorySettings(!isAndroidHorizon)
	const maxRamGb =
		!isAndroidHorizon && memorySettingsQuery.data
			? memorySettingsQuery.data.maxRamMb / 1024
			: undefined

	if (target === null) {
		return null
	}

	const view = buildLaunchStripViewModel(target, maxRamGb, t, locale)

	const identityContent = (
		<>
			<span
				className={cn("size-2 shrink-0 rounded-full", view.dotClassName)}
				style={view.dotStyle}
			/>
			<div className="min-w-0">
				<p className="truncate text-[12.5px] font-semibold text-foreground">{view.title}</p>
				<p className="truncate text-[10.5px] text-muted-foreground">{view.subtitle}</p>
			</div>
		</>
	)

	return (
		<div className="flex items-center justify-between gap-2.5 border-b border-border bg-foreground/3 px-3.5 py-2">
			{target.kind === "java" ? (
				<Link
					to="/instances/$instanceId/mods"
					params={{ instanceId: target.instance.id }}
					className="flex min-w-0 flex-1 items-center gap-2"
				>
					{identityContent}
				</Link>
			) : (
				<div className="flex min-w-0 flex-1 items-center gap-2">{identityContent}</div>
			)}

			{view.isRunning ? (
				<button
					type="button"
					onClick={actions.stop}
					className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-rose-500 px-3.5 text-[12px] font-semibold text-white shadow-md shadow-rose-500/20 transition-all hover:opacity-90"
				>
					<Square className="size-3 fill-current" />
					<span>{t("common.stop")}</span>
				</button>
			) : target.isLaunching ? (
				<button
					type="button"
					onClick={actions.cancelLaunch}
					className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/15 px-3.5 text-[12px] font-semibold text-amber-700 transition-all hover:bg-amber-500/25 dark:text-amber-300"
				>
					<span>{t("common.cancel")}</span>
				</button>
			) : (
				<button
					type="button"
					onClick={() => {
						actions.launch()
					}}
					className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-primary px-3.5 text-[12px] font-semibold text-primary-foreground shadow-md shadow-primary/20 transition-all hover:opacity-90"
				>
					<Play className="size-3.5 fill-current" />
					<span>{view.playLabel}</span>
				</button>
			)}
		</div>
	)
}

export default MobileLaunchStrip
