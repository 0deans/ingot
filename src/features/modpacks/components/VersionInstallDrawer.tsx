import { Link } from "@tanstack/react-router"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { UnifiedContentItem, UnifiedContentVersion } from "@/bindings"
import { useContentDetails } from "@/features/modpacks/api/contentApi"
import { getReleaseCompatibility } from "@/features/modpacks/compatibility"
import InstallSurface from "@/features/modpacks/components/InstallSurface"
import useContentInstall from "@/features/modpacks/hooks/useContentInstall"
import { useInstances } from "@/features/play/api/instancesApi"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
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
	const details = useContentDetails(item.source, item.id)
	const instances = useInstances()

	const [name, setName] = useState(item.title)
	const [instanceId, setInstanceId] = useState(targetInstanceId ?? "")
	const [versionId, setVersionId] = useState(initialVersionId ?? "")
	const [conflict, setConflict] = useState<{ instanceId: string; filename: string } | null>(null)

	const isPack = item.projectType === "modpack"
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
			const disabledReason = unavailable
				? t("modpacks.releaseUnavailable", { defaultValue: "Download unavailable" })
				: undefined
			const keywords = [version.versionNumber, ...version.gameVersions, ...version.loaders]
			return {
				value: version.id,
				label: version.name,
				badge: disabledReason ?? version.versionType,
				keywords,
				disabled: unavailable,
				disabledReason,
			}
		})
	}, [compatibleReleases, t])

	const { pending, progress, installPack, installFile } = useContentInstall(
		name,
		instanceId,
		chosen?.filename ?? "",
	)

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

	return (
		<InstallSurface
			title={t("modpacks.installTitle", { name: item.title })}
			description={item.source}
			pending={pending}
			onClose={onClose}
		>
			<div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4 text-sm">
				<AnimatedCollapse show={details.isError || instances.isError}>
					<p role="alert">
						{t("modpacks.loadError", { defaultValue: "Could not load projects." })}
					</p>
				</AnimatedCollapse>

				{isPack ? (
					<label className="flex min-w-0 flex-col gap-1.5">
						{t("modpacks.instanceName", { defaultValue: "Instance name" })}
						<Input
							disabled={pending}
							value={name}
							onChange={(event) => {
								setName(event.target.value)
							}}
						/>
					</label>
				) : (
					<div className="flex min-w-0 flex-col gap-1.5">
						{t("modpacks.targetInstance", { defaultValue: "Target instance" })}
						{instances.isPending ? (
							<div
								role="status"
								aria-label={t("common.loading", { defaultValue: "Loading…" })}
								className="h-8 w-full animate-pulse rounded-lg border border-input bg-foreground/8 motion-reduce:animate-none"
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
										aria-label={t("modpacks.targetInstance", { defaultValue: "Target instance" })}
										className="w-full"
									>
										<SelectValue>
											{selectedInstance?.name ??
												t("modpacks.selectInstance", { defaultValue: "Select an instance" })}
										</SelectValue>
									</SelectTrigger>
									<SelectContent>
										{instances.data?.map((instance) => {
											return (
												<SelectItem key={instance.id} value={instance.id}>
													{instance.name} · {instance.gameVersion} · {instance.loader}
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
					<p role="alert">
						{t("modpacks.nameExists", {
							defaultValue: "An instance with this name already exists. Choose another name.",
						})}
					</p>
				</AnimatedCollapse>
				<AnimatedCollapse show={showCreateInstance}>
					<Link
						to="/instances/new"
						tabIndex={showCreateInstance ? undefined : -1}
						className="text-primary"
					>
						{t("modpacks.createInstance", { defaultValue: "Create an instance" })}
					</Link>
				</AnimatedCollapse>

				<div className="flex min-w-0 flex-col gap-1.5">
					<span id="install-release-label">{t("modpacks.chooseVersion")}</span>
					{details.isPending ? (
						<div
							role="status"
							aria-label={t("common.loading", { defaultValue: "Loading…" })}
							className="h-8 w-full animate-pulse rounded-lg border border-input bg-foreground/8 motion-reduce:animate-none"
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
								placeholder={t("modpacks.selectVersion", { defaultValue: "Select a release" })}
								searchPlaceholder={t("modpacks.searchVersions", {
									defaultValue: "Search releases, game versions, or loaders",
								})}
								emptyLabel={t("modpacks.noMatchingVersions", {
									defaultValue: "No matching releases",
								})}
								disabled={pending || noCompatibleReleases || details.isError}
							/>
						</ContentStateTransition>
					)}
				</div>

				<AnimatedCollapse show={noCompatibleReleases}>
					<p role="status" className="text-xs text-muted-foreground">
						{t("modpacks.noCompatibleVersions", {
							defaultValue: "No releases match this instance's Minecraft version and loader.",
						})}
					</p>
				</AnimatedCollapse>
				<AnimatedCollapse show={pending && Boolean(progress)}>
					<p role="status" className="text-xs text-muted-foreground">
						{progress?.detail}
						{progress?.percentage != null ? ` · ${progress.percentage}%` : ""}
					</p>
				</AnimatedCollapse>

				<AnimatedCollapse show={showReplacement}>
					<div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-foreground/4 p-3">
						<div className="min-w-0">
							<p id="install-replace-label" className="text-xs font-medium">
								{t("modpacks.replaceExisting", { defaultValue: "File already exists" })}
							</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								{t("modpacks.replaceExistingDescription", {
									defaultValue: "A file with this name is already installed. Replace it?",
								})}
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
						>
							{t("modpacks.replaceFile", { defaultValue: "Replace" })}
						</Button>
					</div>
				</AnimatedCollapse>

				<Button
					type="button"
					disabled={
						!chosen?.downloadUrl ||
						!chosen.filename ||
						(isPack && (!name.trim() || duplicateName)) ||
						(!isPack && (!selectedInstance || showReplacement)) ||
						!instances.isSuccess ||
						pending
					}
					onClick={() => {
						handleInstall("create")
					}}
				>
					{pending
						? t("modpacks.installing", { defaultValue: "Installing…" })
						: t("common.install")}
				</Button>
			</div>
		</InstallSurface>
	)
}

export default VersionInstallDrawer
