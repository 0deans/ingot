import { ArrowLeft, ArrowUpRight, LockKeyhole, Package } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { getAddonPageUrl } from "@/features/servers/components/addons/addonModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatList } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Button } from "@/shared/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

export interface AddonReleaseOption {
	id: string
	label: string
	gameVersions: readonly string[]
	available: boolean
	externalUrl?: string | null
}

interface AddonProjectDetailsProps {
	title: string
	iconUrl?: string | null
	description: string
	pageUrl: string | null
	releases: readonly AddonReleaseOption[]
	children: ReactNode
	canChange: boolean
	pending: boolean
	error: Error | null
	onBack: () => void
	install: (versionId: string) => void
}

const AddonProjectDetails = ({
	title,
	iconUrl,
	description,
	pageUrl,
	releases,
	children,
	canChange,
	pending,
	error,
	onBack,
	install,
}: AddonProjectDetailsProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const labelId = useId()
	const titleId = useId()
	const headingRef = useRef<HTMLHeadingElement>(null)

	const [chosenId, setChosenId] = useState<string | null>(null)

	useEffect(() => {
		headingRef.current?.focus()
	}, [])

	const chosen = releases.find((release) => {
		return release.id === chosenId
	})
	const safePageUrl = getAddonPageUrl(pageUrl)
	const icon = getAddonPageUrl(iconUrl)
	const externalDownload = getAddonPageUrl(chosen?.externalUrl)
	const canInstall = canChange && !pending && chosen?.available === true

	return (
		<section aria-labelledby={titleId} className="grid min-w-0 gap-3">
			<div className="grid min-w-0 gap-3 rounded-2xl border border-border bg-card/65 p-4">
				<div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={onBack}
						disabled={pending}
						className="justify-self-start text-muted-foreground"
					>
						<ArrowLeft aria-hidden />
						{t("servers.addons.backToBrowse")}
					</Button>
					{safePageUrl && (
						<a
							className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
							href={safePageUrl}
							target="_blank"
							rel="noreferrer"
						>
							{t("servers.addons.projectPage")}
							<ArrowUpRight aria-hidden className="size-3.5" />
						</a>
					)}
				</div>
				<header className="flex min-w-0 items-center gap-3 border-t border-border pt-3">
					<span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted text-muted-foreground">
						{icon ? (
							<img src={icon} alt="" className="size-full object-contain" />
						) : (
							<Package aria-hidden className="size-5" />
						)}
					</span>
					<div className="grid min-w-0 gap-1">
						<h3
							id={titleId}
							ref={headingRef}
							tabIndex={-1}
							className="text-base leading-snug font-semibold wrap-anywhere"
						>
							{title}
						</h3>
						{description && (
							<p className="text-sm wrap-anywhere text-muted-foreground">{description}</p>
						)}
					</div>
				</header>
			</div>
			<div className="grid min-w-0 items-start gap-3 @4xl:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
				<div className="grid min-w-0 gap-3 rounded-2xl border border-border bg-card/65 p-4">
					<h4 className="text-sm font-semibold">{t("servers.addons.installation")}</h4>
					{releases.length > 0 && (
						<div className="grid min-w-0 gap-1.5">
							<span id={labelId} className="text-xs font-medium">
								{t("servers.addons.release")}
							</span>
							<Select<string> value={chosenId} disabled={pending} onValueChange={setChosenId}>
								<SelectTrigger
									aria-labelledby={labelId}
									className="min-h-11 w-full min-w-0 pointer-fine:min-h-0"
								>
									<SelectValue placeholder={t("servers.addons.chooseRelease")}>
										{chosen?.label}
									</SelectValue>
								</SelectTrigger>
								<SelectContent
									align="start"
									fitOptions
									className="max-w-[min(26rem,var(--available-width))]"
								>
									{releases.map((release) => {
										return (
											<SelectItem key={release.id} value={release.id}>
												{release.label}
											</SelectItem>
										)
									})}
								</SelectContent>
							</Select>
						</div>
					)}
					{chosen && chosen.gameVersions.length > 0 && (
						<details className="rounded-lg border border-border bg-background/40 px-2.5 py-2 text-xs text-muted-foreground">
							<summary className="cursor-pointer font-medium text-foreground">
								{t("servers.addons.supportedGameVersions", {
									count: chosen.gameVersions.length,
								})}
							</summary>
							<p className="mt-2 wrap-anywhere">{formatList(chosen.gameVersions, locale)}</p>
						</details>
					)}
					{externalDownload && !chosen?.available && (
						<a
							className="w-fit text-sm text-primary underline underline-offset-2"
							href={externalDownload}
							target="_blank"
							rel="noreferrer"
						>
							{t("servers.addons.externalDownload")}
						</a>
					)}

					{!canChange && (
						<p className="flex items-start gap-2 rounded-lg bg-muted/35 p-2.5 text-xs text-muted-foreground">
							<LockKeyhole aria-hidden className="size-4 shrink-0" />
							{t("servers.addons.stopToInstall")}
						</p>
					)}

					{error && (
						<p role="alert" className="text-sm wrap-anywhere text-destructive">
							{getApiErrorMessage(error, t("servers.addons.installFailed"))}
						</p>
					)}
					<Button
						type="button"
						disabled={!canInstall}
						onClick={() => {
							if (canInstall && chosen) {
								install(chosen.id)
							}
						}}
						className="min-h-11 w-full pointer-fine:min-h-0"
					>
						{pending ? t("common.loading") : t("common.install")}
					</Button>
				</div>
				<div className="grid min-w-0 gap-3">{children}</div>
			</div>
		</section>
	)
}

export default AddonProjectDetails
