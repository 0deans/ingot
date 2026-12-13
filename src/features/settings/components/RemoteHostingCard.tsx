import { AlertTriangle, Globe, Loader2, RefreshCw, Shield, Wifi } from "lucide-react"
import { type FormEvent, useState } from "react"
import { useTranslation } from "react-i18next"
import type {
	RemoteConnectivityMode,
	RemoteHostState,
	RemoteHostUnavailableReason,
} from "@/bindings"
import {
	useClearCustomRelay,
	useRemoteSettings,
	useSetCustomRelay,
	useSetHostEnabled,
	useSetRemoteConnectivity,
} from "@/features/settings/api/remoteApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { Switch } from "@/shared/ui/switch"

const UNAVAILABLE_REASON_KEYS = {
	connectivityModeGated: "settings.remote.hosting.unavailableReasons.connectivityModeGated",
	unsupportedPlatform: "settings.remote.hosting.unavailableReasons.unsupportedPlatform",
	vaultLocked: "settings.remote.hosting.unavailableReasons.vaultLocked",
	vaultUnavailable: "settings.remote.hosting.unavailableReasons.vaultUnavailable",
	missingIdentityWithExistingTrust:
		"settings.remote.hosting.unavailableReasons.missingIdentityWithExistingTrust",
	identityKeyMismatch: "settings.remote.hosting.unavailableReasons.identityKeyMismatch",
	trustStoreCorruptOrUnavailable:
		"settings.remote.hosting.unavailableReasons.trustStoreCorruptOrUnavailable",
	inboundAccessHalted: "settings.remote.hosting.unavailableReasons.inboundAccessHalted",
	endpointBindFailed: "settings.remote.hosting.unavailableReasons.endpointBindFailed",
} as const satisfies Record<RemoteHostUnavailableReason["code"], string>

type HostStatusLabelKey =
	| "common.loading"
	| "settings.remote.hosting.statusDisabled"
	| "settings.remote.hosting.statusStarting"
	| "settings.remote.hosting.statusListening"
	| "settings.remote.hosting.statusUnavailable"

const getHostStatusMeta = (
	hostState: RemoteHostState | undefined,
	isLoading: boolean,
): { labelKey: HostStatusLabelKey; badgeClass: string } => {
	if (!hostState && isLoading) {
		return {
			labelKey: "common.loading",
			badgeClass: "border-border bg-foreground/5 text-muted-foreground",
		}
	}
	if (!hostState || hostState.status === "disabled") {
		return {
			labelKey: "settings.remote.hosting.statusDisabled",
			badgeClass: "border-border bg-foreground/5 text-muted-foreground",
		}
	}
	if (hostState.status === "starting") {
		return {
			labelKey: "settings.remote.hosting.statusStarting",
			badgeClass: "border-primary/30 bg-primary/10 text-primary",
		}
	}
	if (hostState.status === "listening") {
		return {
			labelKey: "settings.remote.hosting.statusListening",
			badgeClass: "border-emerald-500/35 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
		}
	}
	return {
		labelKey: "settings.remote.hosting.statusUnavailable",
		badgeClass: "border-destructive/35 bg-destructive/10 text-destructive",
	}
}

const RemoteHostingCard = () => {
	const { t } = useTranslation()
	const settingsQuery = useRemoteSettings()
	const setHostEnabled = useSetHostEnabled()
	const setConnectivity = useSetRemoteConnectivity()
	const setCustomRelay = useSetCustomRelay()
	const clearCustomRelay = useClearCustomRelay()

	const [editedRelayUrl, setEditedRelayUrl] = useState<string | null>(null)
	const [relayConsentAccepted, setRelayConsentAccepted] = useState(false)

	const settings = settingsQuery.data
	const busy =
		setHostEnabled.isPending ||
		setConnectivity.isPending ||
		setCustomRelay.isPending ||
		clearCustomRelay.isPending
	const activeError =
		setHostEnabled.error ??
		setConnectivity.error ??
		setCustomRelay.error ??
		clearCustomRelay.error ??
		settingsQuery.error
	const statusMeta = getHostStatusMeta(settings?.hostState, settingsQuery.isLoading)

	const unavailableReasonText =
		settings?.hostState.status === "unavailable"
			? t(UNAVAILABLE_REASON_KEYS[settings.hostState.reason.code])
			: null

	const isHalted =
		settings?.hostState.status === "unavailable" &&
		settings.hostState.reason.code === "inboundAccessHalted"

	const relayInputValue = editedRelayUrl ?? settings?.customRelayUrl ?? ""
	const trimmedRelayInput = relayInputValue.trim()
	const canSaveRelay = Boolean(
		settings && settings.customRelaySupported && !busy && trimmedRelayInput.length > 0,
	)
	const canClearRelay = Boolean(settings?.customRelayUrl && !busy)
	const needsMetadataConsent = Boolean(
		settings && settings.internetSupported && settings.requestedMode !== "internet",
	)
	const internetButtonDisabled =
		!settings ||
		busy ||
		!settings.internetSupported ||
		(needsMetadataConsent && !relayConsentAccepted)

	const handleToggleHost = (checked: boolean) => {
		setHostEnabled.mutate(checked)
	}

	const handleSelectMode = (mode: RemoteConnectivityMode) => {
		if (!settings || settings.requestedMode === mode) {
			return
		}
		if (mode === "internet" && !relayConsentAccepted) {
			return
		}
		setConnectivity.mutate(mode, {
			onSuccess: (updated) => {
				if (updated.requestedMode === "lanOnly") {
					setRelayConsentAccepted(false)
				}
			},
		})
	}

	const handleSaveRelay = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (!canSaveRelay) {
			return
		}
		setCustomRelay.mutate(trimmedRelayInput, {
			onSuccess: () => {
				setRelayConsentAccepted(false)
				setEditedRelayUrl(null)
			},
		})
	}

	const handleClearRelay = () => {
		if (!canClearRelay) {
			return
		}
		clearCustomRelay.mutate(undefined, {
			onSuccess: (updated) => {
				setEditedRelayUrl(null)
				if (updated.requestedMode === "lanOnly") {
					setRelayConsentAccepted(false)
				}
			},
		})
	}

	const renderUnavailableBanner = () => {
		if (!unavailableReasonText) {
			return null
		}
		return (
			<div
				role="alert"
				className="flex items-start gap-2.5 rounded-xl border border-destructive/35 bg-destructive/8 px-3 py-2.5 text-xs text-destructive"
			>
				<AlertTriangle className="mt-0.5 size-4 shrink-0" />
				<p className="min-w-0 flex-1 leading-relaxed">{unavailableReasonText}</p>
			</div>
		)
	}

	const renderConnectivityFooter = () => {
		if (!settings) {
			return null
		}
		if (!settings.internetSupported && settings.internetGatedReason) {
			return (
				<div className="mt-2 grid gap-1.5">
					<p className="text-[11px] text-muted-foreground">
						{t("settings.remote.hosting.internetGatedNotice", {
							reason: settings.internetGatedReason,
						})}
					</p>
					{!settings.publicInternetSupported && (
						<span className="inline-flex w-fit items-center rounded-full border border-border bg-foreground/5 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
							{t("settings.remote.hosting.publicRelaysGatedBadge")}
						</span>
					)}
				</div>
			)
		}

		return (
			<div className="mt-2.5 grid gap-2">
				{settings.publicInternetSupported && !settings.customRelayUrl && (
					<p className="text-[11px] text-muted-foreground">
						{settings.requestedMode === "internet"
							? t("settings.remote.hosting.publicRelaySelected")
							: t("settings.remote.hosting.publicRelayAvailable")}
					</p>
				)}
				{settings.customRelayUrl && settings.relayPolicy === "customOnly" && (
					<p className="text-[11px] text-emerald-700 dark:text-emerald-400">
						{t("settings.remote.hosting.customRelayActiveNotice", {
							url: settings.customRelayUrl,
						})}
					</p>
				)}
				{settings.customRelayUrl && settings.requestedMode === "lanOnly" && (
					<p className="text-[11px] text-muted-foreground">
						{t("settings.remote.hosting.customRelaySavedNotice", {
							url: settings.customRelayUrl,
						})}
					</p>
				)}
				{!settings.publicInternetSupported && (
					<span className="inline-flex w-fit items-center rounded-full border border-border bg-foreground/5 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
						{t("settings.remote.hosting.publicRelaysGatedBadge")}
					</span>
				)}
				{needsMetadataConsent && (
					<div className="grid gap-2 rounded-xl border border-amber-500/30 bg-amber-500/8 px-3 py-2.5">
						<p className="text-[11px] leading-relaxed text-foreground">
							{t("settings.remote.hosting.metadataConsentNotice")}
						</p>
						<label className="flex cursor-pointer items-start gap-2 text-[11px] text-foreground">
							<input
								type="checkbox"
								checked={relayConsentAccepted}
								disabled={busy}
								onChange={(event) => {
									setRelayConsentAccepted(event.target.checked)
								}}
								className="mt-0.5 size-3.5 shrink-0 accent-primary"
							/>
							<span>{t("settings.remote.hosting.metadataConsentCheckbox")}</span>
						</label>
					</div>
				)}
			</div>
		)
	}

	const renderErrorAlert = () => {
		if (!activeError) {
			return null
		}
		const fallback = settingsQuery.isError
			? t("settings.remote.hosting.loadError")
			: t("settings.remote.hosting.updateError")
		return (
			<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/35 bg-destructive/8 px-3 py-2">
				<p role="alert" className="min-w-0 flex-1 text-xs wrap-anywhere text-destructive">
					{getApiErrorMessage(activeError, fallback)}
				</p>
				{settingsQuery.isError && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							void settingsQuery.refetch()
						}}
						className="cursor-pointer rounded-lg text-xs"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("common.retry")}</span>
					</Button>
				)}
			</div>
		)
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={Shield}
					title={t("settings.remote.hosting.title")}
					description={t("settings.remote.hosting.description")}
				/>
				<div className="flex items-center gap-2">
					{settingsQuery.isLoading && (
						<Loader2 className="size-3.5 animate-spin text-muted-foreground" />
					)}
					<span
						className={cn(
							"inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
							statusMeta.badgeClass,
						)}
					>
						{t(statusMeta.labelKey)}
					</span>
				</div>
			</SettingsSectionCard.Header>

			<SettingsSectionCard.Body className="grid gap-3">
				{renderUnavailableBanner()}

				<SettingsSectionCard.Row
					title={t("settings.remote.hosting.toggleLabel")}
					description={t("settings.remote.hosting.toggleDescription")}
					footer={
						settings ? (
							<div className="mt-2 grid gap-1.5">
								{!settings.hostingSupported ? (
									<p className="text-[11px] text-muted-foreground">
										{t("settings.remote.hosting.hostingUnsupportedNotice")}
									</p>
								) : null}
								<p className="text-[11px] text-muted-foreground">
									{t("settings.remote.hosting.activeSessions", {
										inbound: settings.activeInboundSessions,
										outbound: settings.activeOutboundSessions,
									})}
								</p>
							</div>
						) : null
					}
				>
					<Switch
						checked={settings?.hostEnabled ?? false}
						disabled={
							!settings || busy || (!settings.hostingSupported && !settings.hostEnabled) || isHalted
						}
						onCheckedChange={handleToggleHost}
						aria-label={t("settings.remote.hosting.toggleLabel")}
					/>
				</SettingsSectionCard.Row>

				{settings ? (
					<SettingsSectionCard.Row
						title={t("settings.remote.hosting.lanScopeLabel")}
						footer={
							settings.lanScope === "loopbackOnly" ? (
								<div
									role="alert"
									className="mt-2 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-950 dark:text-amber-200"
								>
									<AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
									<p className="min-w-0 flex-1">
										{t("settings.remote.hosting.lanLoopbackOnlyWarning")}
									</p>
								</div>
							) : settings.hostState.status === "listening" ? (
								<div className="mt-2 grid gap-1 text-[11px]">
									<span className="font-medium text-muted-foreground">
										{t("settings.remote.hosting.localListenAddressesLabel")}:
									</span>
									{settings.localListenAddresses.length > 0 ? (
										<div className="flex flex-wrap items-center gap-1.5">
											{settings.localListenAddresses.map((address) => {
												return (
													<code
														key={address}
														className="rounded border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground"
													>
														{address}
													</code>
												)
											})}
										</div>
									) : (
										<span className="text-muted-foreground">
											{t("settings.remote.hosting.localListenAddressesEmpty")}
										</span>
									)}
								</div>
							) : null
						}
					>
						<div className="flex flex-wrap items-center gap-1.5">
							<span
								className={cn(
									"inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
									settings.lanScope === "loopbackOnly"
										? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
										: "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
								)}
							>
								{settings.lanScope === "loopbackOnly"
									? t("settings.remote.hosting.lanScopeLoopbackOnly")
									: t("settings.remote.hosting.lanScopeLocalInterfaces")}
							</span>
							{settings.lanScope === "localInterfaces" ? (
								<span
									className={cn(
										"inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium",
										settings.lanDiscoveryActive
											? "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
											: "border-border bg-foreground/5 text-muted-foreground",
									)}
								>
									{settings.lanDiscoveryActive
										? t("settings.remote.hosting.lanDiscoveryActive")
										: t("settings.remote.hosting.lanDiscoveryInactive")}
								</span>
							) : null}
						</div>
					</SettingsSectionCard.Row>
				) : null}

				<SettingsSectionCard.Row
					title={t("settings.remote.hosting.connectivityLabel")}
					description={t("settings.remote.hosting.connectivityDescription")}
					footer={renderConnectivityFooter()}
				>
					<div className="flex shrink-0 items-center gap-1.5">
						<Button
							type="button"
							size="xs"
							variant={settings?.requestedMode === "lanOnly" ? "default" : "secondary"}
							aria-pressed={settings?.requestedMode === "lanOnly"}
							disabled={!settings || busy}
							onClick={() => {
								handleSelectMode("lanOnly")
							}}
							className="cursor-pointer rounded-md px-2.5 text-[11px] font-semibold"
						>
							<Wifi className="size-3 shrink-0" />
							<span>{t("settings.remote.hosting.modeLanOnly")}</span>
						</Button>
						<Button
							type="button"
							size="xs"
							variant={settings?.requestedMode === "internet" ? "default" : "secondary"}
							aria-pressed={settings?.requestedMode === "internet"}
							disabled={internetButtonDisabled}
							onClick={() => {
								handleSelectMode("internet")
							}}
							className="cursor-pointer rounded-md px-2.5 text-[11px] font-semibold"
						>
							<Globe className="size-3 shrink-0" />
							<span>{t("settings.remote.hosting.modeInternet")}</span>
						</Button>
					</div>
				</SettingsSectionCard.Row>

				<SettingsSectionCard.Row
					title={t("settings.remote.hosting.customRelayLabel")}
					description={t("settings.remote.hosting.customRelayDescription")}
					footer={
						settings && !settings.customRelaySupported ? (
							<p className="mt-2 text-[11px] text-muted-foreground">
								{t("settings.remote.hosting.customRelayUnsupportedNotice")}
							</p>
						) : (
							<form onSubmit={handleSaveRelay} className="mt-2.5 flex flex-wrap items-center gap-2">
								<Input
									type="text"
									value={relayInputValue}
									disabled={!settings || !settings.customRelaySupported || busy}
									onChange={(event) => {
										setEditedRelayUrl(event.target.value)
									}}
									placeholder={t("settings.remote.hosting.customRelayPlaceholder")}
									aria-label={t("settings.remote.hosting.customRelayInputLabel")}
									className="min-w-0 flex-1 font-mono text-xs"
								/>
								<Button
									type="submit"
									size="sm"
									disabled={!canSaveRelay}
									className="cursor-pointer rounded-lg text-xs font-semibold"
								>
									{t("settings.remote.hosting.saveRelayButton")}
								</Button>
								{settings?.customRelayUrl && (
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={!canClearRelay}
										onClick={handleClearRelay}
										className="cursor-pointer rounded-lg text-xs"
									>
										{t("settings.remote.hosting.clearRelayButton")}
									</Button>
								)}
							</form>
						)
					}
				>
					{null}
				</SettingsSectionCard.Row>

				<SettingsSectionCard.Row
					title={t("settings.remote.hosting.localPeerIdLabel")}
					description={
						settings?.localPeerId ? undefined : t("settings.remote.hosting.localPeerIdPending")
					}
				>
					{settings?.localPeerId ? (
						<code className="max-w-full rounded-md bg-foreground/6 px-2 py-1 font-mono text-[11px] break-all text-foreground">
							{settings.localPeerId}
						</code>
					) : null}
				</SettingsSectionCard.Row>

				{renderErrorAlert()}
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default RemoteHostingCard
