import { Link } from "@tanstack/react-router"
import { AlertCircle, Download, Loader2 } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentItem, UnifiedContentVersion } from "@/bindings"
import { useContentDetails } from "@/features/modpacks/api/contentApi"
import { getReleaseCompatibility } from "@/features/modpacks/compatibility"
import InstallProgressCard from "@/features/modpacks/components/InstallProgressCard"
import InstallSurface from "@/features/modpacks/components/InstallSurface"
import useContentInstall from "@/features/modpacks/hooks/useContentInstall"
import { useInstances } from "@/features/play/api/instancesApi"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import {
	formatContentSource,
	formatLoaderLabel,
	formatProcessPhase,
	formatReleaseChannel,
} from "@/shared/i18n/domainLabels"
import { formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import {
	buildContentProjectKey,
	resolveInstallProgressPct,
} from "@/shared/stores/useContentInstallStore"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import SearchableSelect, { type SearchableSelectOption } from "@/shared/ui/searchable-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface VersionInstallDrawerProps {
	item: Pick<UnifiedContentItem, "id" | "source" | "projectType" | "title">
	targetInstanceId?: string
	initialVersionId?: string
	onClose: () => void
}

const EMPTY_RELEASES: readonly UnifiedContentVersion[] = []

const VersionInstallDrawer = ({
	item,
	targetInstanceId,
	initialVersionId,
	onClose,
}: VersionInstallDrawerProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const details = useContentDetails(item.source, item.id)
	const instances = useInstances()

	const [name, setName] = useState(item.title)
	const [instanceId, setInstanceId] = useState(targetInstanceId ?? "")
	const [versionId, setVersionId] = useState(initialVersionId ?? "")
	const [conflict, setConflict] = useState<{ instanceId: string; filename: string } | null>(null)

	const isPack = item.projectType === "modpack"
	const projectKey = buildContentProjectKey(item.source, item.id)
	const selectedInstance = instances.data?.find((instance) => {
		return instance.id === instanceId
	})
	const releases = details.data?.versions ?? EMPTY_RELEASES

	const compatibleReleases = useMemo(() => {
		if (isPack || !selectedInstance) {
			return releases
		}
		return releases.filter((version) => {
			return getReleaseCompatibility(selectedInstance, version, item.projectType) === "compatible"
		})
	}, [isPack, item.projectType, releases, selectedInstance])

	const chosen = useMemo(() => {
		const selected = compatibleReleases.find((version) => {
			return version.id === versionId
		})
		if (selected) {
			return selected
		}
		const requestedExists = releases.some((version) => {
			return version.id === versionId
		})
		if (versionId && !requestedExists) {
			return undefined
		}
		const stableReleases = compatibleReleases.filter((version) => {
			return (
				version.versionType.toLowerCase() === "release" && version.downloadUrl && version.filename
			)
		})
		const timestamped = stableReleases.map((version) => {
			return {
				version,
				timestamp: Date.parse(version.datePublished),
			}
		})
		timestamped.sort((left, right) => {
			return right.timestamp - left.timestamp
		})
		return timestamped[0]?.version
	}, [compatibleReleases, releases, versionId])

	const releaseOptions = useMemo<SearchableSelectOption[]>(() => {
		return compatibleReleases.map((version) => {
			const unavailable = !version.downloadUrl || !version.filename
			const disabledReason = unavailable ? t("modpacks.releaseUnavailable") : undefined
			const keywords = [version.versionNumber, ...version.gameVersions, ...version.loaders]
			return {
				value: version.id,
				label: version.name,
				badge: disabledReason ?? formatReleaseChannel(version.versionType, t),
				keywords,
				disabled: unavailable,
				disabledReason,
			}
		})
	}, [compatibleReleases, t])

	const { pending, activeInstall, progress, installPack, installFile } = useContentInstall({
		projectKey,
		projectType: item.projectType,
		title: item.title,
		name,
		instanceId,
		instanceName: selectedInstance?.name,
		filename: chosen?.filename ?? "",
	})

	const duplicateName =
		instances.data?.some((instance) => {
			return instance.name.toLowerCase() === name.trim().toLowerCase()
		}) ?? false
	const showReplacement =
		!isPack &&
		Boolean(
			selectedInstance &&
			chosen &&
			conflict?.instanceId === selectedInstance.id &&
			conflict.filename === chosen.filename,
		)
	const showCreateInstance = !isPack && instances.isSuccess && instances.data.length === 0
	const noCompatibleReleases =
		!isPack && Boolean(selectedInstance) && releases.length > 0 && compatibleReleases.length === 0

	const progressDetail =
		progress?.detail ||
		(progress?.phase ? formatProcessPhase(progress.phase, t) : undefined) ||
		activeInstall?.subtitle ||
		t("modpacks.preparingDownload")
	const progressPct = resolveInstallProgressPct(progress?.percentage)
	let installButtonLabel = t("common.install")
	if (pending && progressPct !== null) {
		installButtonLabel = t("modpacks.installingPercent", {
			percent: formatPercent(progressPct / 100, locale, { maximumFractionDigits: 0 }),
		})
	} else if (pending) {
		installButtonLabel = t("modpacks.installing")
	}

	const handleInstall = (mode: "create" | "replace") => {
		if (!chosen || !chosen.downloadUrl || !chosen.filename || pending) {
			return
		}
		if (!isPack) {
			if (!selectedInstance || (mode === "replace" && !showReplacement)) {
				return
			}
			installFile(
				{
					instanceId: selectedInstance.id,
					projectType: item.projectType,
					downloadUrl: chosen.downloadUrl,
					filename: chosen.filename,
					mode,
				},
				() => {
					setConflict({ instanceId: selectedInstance.id, filename: chosen.filename })
				},
			)
			return
		}
		if (!name.trim() || duplicateName) {
			return
		}
		installPack({
			name: name.trim(),
			source: item.source,
			downloadUrl: chosen.downloadUrl,
			filename: chosen.filename,
		})
	}

	const installDisabled =
		!chosen?.downloadUrl ||
		!chosen.filename ||
		(isPack && (!name.trim() || duplicateName)) ||
		(!isPack && (!selectedInstance || showReplacement)) ||
		!instances.isSuccess ||
		pending

	return (
		<InstallSurface
			title={item.title}
			description={formatContentSource(item.source, t)}
			onClose={onClose}
		>
			<div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 text-sm sm:p-5">
				<AnimatedCollapse show={details.isError || instances.isError}>
					<div
						role="alert"
						className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/8 px-3 py-2.5 text-xs text-destructive"
					>
						<AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
						<p>{t("modpacks.loadError")}</p>
					</div>
				</AnimatedCollapse>

				{isPack ? (
					<label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-foreground">
						<span>{t("modpacks.instanceName")}</span>
						<Input
							disabled={pending}
							value={name}
							onChange={(event) => {
								setName(event.target.value)
							}}
							className="h-9 rounded-xl"
						/>
					</label>
				) : (
					<div className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-foreground">
						<span>{t("modpacks.targetInstance")}</span>
						{instances.isPending ? (
							<div
								role="status"
								aria-label={t("common.loading")}
								className="h-9 w-full animate-pulse rounded-xl border border-input bg-foreground/8 motion-reduce:animate-none"
							/>
						) : (
							<ContentStateTransition stateKey="instances-loaded">
								<Select
									disabled={pending}
									value={instanceId || "__none__"}
									onValueChange={(value) => {
										if (value !== null) {
											setInstanceId(value === "__none__" ? "" : value)
											setConflict(null)
										}
									}}
								>
									<SelectTrigger
										aria-label={t("modpacks.targetInstance")}
										title={selectedInstance?.name}
										className="h-9 w-full min-w-0 rounded-xl"
									>
										<SelectValue className="min-w-0 flex-1 truncate text-left">
											{selectedInstance?.name ?? t("modpacks.selectInstance")}
										</SelectValue>
									</SelectTrigger>
									<SelectContent>
										{instances.data?.map((instance) => {
											return (
												<SelectItem key={instance.id} value={instance.id}>
													{t("common.metaTriple", {
														first: instance.name,
														second: instance.gameVersion,
														third: formatLoaderLabel(instance.loader, t),
													})}
												</SelectItem>
											)
										})}
									</SelectContent>
								</Select>
							</ContentStateTransition>
						)}
					</div>
				)}

				<AnimatedCollapse show={duplicateName && isPack}>
					<p
						role="alert"
						className="rounded-xl border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive"
					>
						{t("modpacks.nameExists")}
					</p>
				</AnimatedCollapse>
				<AnimatedCollapse show={showCreateInstance}>
					<Link
						to="/instances/new"
						tabIndex={showCreateInstance ? undefined : -1}
						className="inline-flex w-fit text-xs font-medium text-primary hover:underline"
					>
						{t("modpacks.createInstance")}
					</Link>
				</AnimatedCollapse>

				<div className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-foreground">
					<span id="install-release-label">{t("modpacks.chooseVersion")}</span>
					{details.isPending ? (
						<div
							role="status"
							aria-label={t("common.loading")}
							className="h-9 w-full animate-pulse rounded-xl border border-input bg-foreground/8 motion-reduce:animate-none"
						/>
					) : (
						<ContentStateTransition stateKey="releases-loaded">
							<SearchableSelect
								ariaLabelledBy="install-release-label"
								value={chosen?.id ?? ""}
								options={releaseOptions}
								onValueChange={(value) => {
									setVersionId(value)
									setConflict(null)
								}}
								placeholder={t("modpacks.selectVersion")}
								searchPlaceholder={t("modpacks.searchVersions")}
								emptyLabel={t("modpacks.noMatchingVersions")}
								disabled={pending || noCompatibleReleases || details.isError}
							/>
						</ContentStateTransition>
					)}
				</div>

				<AnimatedCollapse show={noCompatibleReleases}>
					<p role="status" className="text-xs text-muted-foreground">
						{t("modpacks.noCompatibleVersions")}
					</p>
				</AnimatedCollapse>

				<AnimatedCollapse show={pending}>
					<InstallProgressCard
						detail={progressDetail}
						percentage={progress?.percentage}
						hint={t("modpacks.continuesInBackground")}
					/>
				</AnimatedCollapse>

				<AnimatedCollapse show={showReplacement}>
					<div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 p-3.5 sm:items-center">
						<div className="min-w-0 flex-1">
							<p id="install-replace-label" className="text-xs font-semibold text-foreground">
								{t("modpacks.replaceExisting")}
							</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								{t("modpacks.replaceExistingDescription")}
							</p>
						</div>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={!showReplacement || pending}
							onClick={() => {
								handleInstall("replace")
							}}
							className="shrink-0 cursor-pointer rounded-xl text-xs"
						>
							{t("modpacks.replaceFile")}
						</Button>
					</div>
				</AnimatedCollapse>

				<div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
					{pending ? (
						<Button
							type="button"
							variant="outline"
							onClick={onClose}
							className="h-9 cursor-pointer rounded-xl text-xs font-medium"
						>
							{t("modpacks.continueInBackground")}
						</Button>
					) : null}
					<Button
						type="button"
						disabled={installDisabled}
						onClick={() => {
							handleInstall("create")
						}}
						className="h-9 cursor-pointer rounded-xl px-4 text-xs font-semibold"
					>
						{pending ? (
							<Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
						) : (
							<Download aria-hidden="true" className="size-3.5 shrink-0" />
						)}
						<span>{installButtonLabel}</span>
					</Button>
				</div>
			</div>
		</InstallSurface>
	)
}

export default VersionInstallDrawer
