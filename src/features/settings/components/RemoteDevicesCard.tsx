import {
	AlertTriangle,
	Check,
	ChevronDown,
	Laptop,
	Loader2,
	Pencil,
	RefreshCw,
	ShieldAlert,
	Trash2,
	X,
} from "lucide-react"
import { type FormEvent, useState } from "react"
import { useTranslation } from "react-i18next"
import type { RemoteGrantLevel, RemotePairedPeer } from "@/bindings"
import { useServers } from "@/features/servers/api/serversApi"
import {
	getRemotePeerDisplayName,
	useRemotePeers,
	useRevokeRemotePeer,
	useSetPeerAddresses,
	useSetPeerDisplayName,
	useSetRemoteGrant,
} from "@/features/settings/api/remoteApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatDateTime } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import { Input } from "@/shared/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { Textarea } from "@/shared/ui/textarea"

const GRANT_LEVELS: readonly RemoteGrantLevel[] = ["none", "view", "operate", "admin"]

type ParsedRecoveryAddressesResult = { valid: true; addresses: string[] } | { valid: false }

const parseRecoveryAddressesInput = (raw: string): ParsedRecoveryAddressesResult => {
	if (raw.length === 0) {
		return { valid: true, addresses: [] }
	}
	const segments = raw.split(/[\n,]+/)
	const tokens: string[] = []
	for (const segment of segments) {
		const trimmed = segment.trim()
		if (trimmed.length === 0) {
			continue
		}
		if (/\s/.test(trimmed)) {
			return { valid: false }
		}
		tokens.push(trimmed)
	}
	if (tokens.length === 0) {
		return { valid: false }
	}
	return { valid: true, addresses: tokens }
}

const isRemoteGrantLevel = (value: string | null): value is RemoteGrantLevel => {
	if (value === null) {
		return false
	}
	return GRANT_LEVELS.some((level) => {
		return level === value
	})
}

const getGrantForServer = (peer: RemotePairedPeer, serverId: string): RemoteGrantLevel => {
	const found = peer.grants.find((entry) => {
		return entry.serverId === serverId
	})
	return found?.level ?? "none"
}

const RemoteDevicesCard = () => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const peersQuery = useRemotePeers()
	const serversQuery = useServers()
	const setGrant = useSetRemoteGrant()
	const revokePeer = useRevokeRemotePeer()
	const setPeerAddresses = useSetPeerAddresses()
	const setPeerDisplayName = useSetPeerDisplayName()

	const [peerToRevoke, setPeerToRevoke] = useState<RemotePairedPeer | null>(null)
	const [editingNamePeerId, setEditingNamePeerId] = useState<string | null>(null)
	const [nameDraft, setNameDraft] = useState("")
	const [addressDraftsByPeer, setAddressDraftsByPeer] = useState<Record<string, string>>({})
	const [addressErrorsByPeer, setAddressErrorsByPeer] = useState<Record<string, string>>({})
	const [savingAddressPeerId, setSavingAddressPeerId] = useState<string | null>(null)
	const [expandedAddressesByPeer, setExpandedAddressesByPeer] = useState<Record<string, boolean>>(
		{},
	)

	const trustSummary = peersQuery.data
	const peers = trustSummary?.peers ?? []
	const servers = serversQuery.data ?? []
	const busy =
		setGrant.isPending ||
		revokePeer.isPending ||
		setPeerAddresses.isPending ||
		setPeerDisplayName.isPending
	const activeError =
		setGrant.error ?? revokePeer.error ?? setPeerDisplayName.error ?? peersQuery.error

	const grantLabels: Record<RemoteGrantLevel, string> = {
		none: t("settings.remote.devices.grants.none"),
		view: t("settings.remote.devices.grants.view"),
		operate: t("settings.remote.devices.grants.operate"),
		admin: t("settings.remote.devices.grants.admin"),
	}

	const handleConfirmRevoke = () => {
		if (!peerToRevoke || revokePeer.isPending) {
			return
		}
		const targetPeerId = peerToRevoke.peerId
		revokePeer.mutate(targetPeerId, {
			onSuccess: () => {
				setPeerToRevoke(null)
			},
		})
	}

	const clearPeerAddressError = (peerId: string) => {
		setAddressErrorsByPeer((previous) => {
			if (!(peerId in previous)) {
				return previous
			}
			const entries = Object.entries(previous).filter(([id]) => {
				return id !== peerId
			})
			return Object.fromEntries(entries)
		})
	}

	const clearPeerAddressDraft = (peerId: string) => {
		setAddressDraftsByPeer((previous) => {
			if (!(peerId in previous)) {
				return previous
			}
			const entries = Object.entries(previous).filter(([id]) => {
				return id !== peerId
			})
			return Object.fromEntries(entries)
		})
	}

	const submitPeerAddresses = (peerId: string, addresses: string[]) => {
		clearPeerAddressError(peerId)
		setSavingAddressPeerId(peerId)
		setPeerAddresses.mutate(
			{ peerId, addresses },
			{
				onSuccess: () => {
					clearPeerAddressDraft(peerId)
					clearPeerAddressError(peerId)
					setSavingAddressPeerId(null)
				},
				onError: (error: unknown) => {
					setSavingAddressPeerId(null)
					setAddressErrorsByPeer((previous) => {
						return {
							...previous,
							[peerId]: getApiErrorMessage(
								error,
								t("settings.remote.devices.addressesUpdateError"),
							),
						}
					})
				},
			},
		)
	}

	const handleSavePeerAddresses = (event: FormEvent<HTMLFormElement>, peer: RemotePairedPeer) => {
		event.preventDefault()
		if (busy) {
			return
		}
		const draftValue = addressDraftsByPeer[peer.peerId]
		const rawInput = draftValue ?? peer.manualAddresses.join(", ")
		const parsed = parseRecoveryAddressesInput(rawInput)
		if (!parsed.valid) {
			setAddressErrorsByPeer((previous) => {
				return {
					...previous,
					[peer.peerId]: t("settings.remote.devices.invalidAddressesClientError"),
				}
			})
			return
		}
		submitPeerAddresses(peer.peerId, parsed.addresses)
	}

	const handleClearPeerAddresses = (peer: RemotePairedPeer) => {
		if (busy) {
			return
		}
		setAddressDraftsByPeer((previous) => {
			return {
				...previous,
				[peer.peerId]: "",
			}
		})
		submitPeerAddresses(peer.peerId, [])
	}

	const renderPeerAddressesSection = (peer: RemotePairedPeer) => {
		const peerLabel = getRemotePeerDisplayName(peer)
		const draftValue = addressDraftsByPeer[peer.peerId]
		const inputValue = draftValue ?? peer.manualAddresses.join(", ")
		const peerAddressError = addressErrorsByPeer[peer.peerId]
		const isSavingPeer = setPeerAddresses.isPending && savingAddressPeerId === peer.peerId
		const canSave = !busy && (inputValue.length > 0 || peer.manualAddresses.length > 0)
		const canClear = !busy && (peer.manualAddresses.length > 0 || inputValue.length > 0)

		return (
			<div className="grid gap-2.5 rounded-lg border border-border/70 bg-background/50 p-2.5">
				<div className="grid gap-1 text-[11px]">
					<div className="flex flex-wrap items-baseline gap-1.5">
						<span className="font-medium text-muted-foreground">
							{t("common.labelColon", {
								label: t("settings.remote.devices.lastKnownAddressesLabel"),
							})}
						</span>
						{peer.lastKnownAddresses.length > 0 ? (
							<div className="flex flex-wrap items-center gap-1">
								{peer.lastKnownAddresses.map((address) => {
									return (
										<code
											key={address}
											className="rounded border border-border/70 bg-foreground/5 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground"
										>
											{address}
										</code>
									)
								})}
							</div>
						) : (
							<span className="text-muted-foreground">
								{t("settings.remote.devices.lastKnownAddressesEmpty")}
							</span>
						)}
					</div>

					<div className="flex flex-wrap items-baseline gap-1.5">
						<span className="font-medium text-muted-foreground">
							{t("common.labelColon", {
								label: t("settings.remote.devices.manualAddressesLabel"),
							})}
						</span>
						{peer.manualAddresses.length > 0 ? (
							<div className="flex flex-wrap items-center gap-1">
								{peer.manualAddresses.map((address) => {
									return (
										<code
											key={address}
											className="rounded border border-border/70 bg-foreground/5 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground"
										>
											{address}
										</code>
									)
								})}
							</div>
						) : (
							<span className="text-muted-foreground">
								{t("settings.remote.devices.manualAddressesEmpty")}
							</span>
						)}
					</div>
				</div>

				<form
					onSubmit={(event) => {
						handleSavePeerAddresses(event, peer)
					}}
					className="grid gap-2"
				>
					<p className="text-[11px] text-muted-foreground">
						{t("settings.remote.devices.manualAddressesHelp")}
					</p>
					<Textarea
						rows={2}
						value={inputValue}
						disabled={busy}
						onChange={(event) => {
							const nextValue = event.target.value
							setAddressDraftsByPeer((previous) => {
								return {
									...previous,
									[peer.peerId]: nextValue,
								}
							})
							clearPeerAddressError(peer.peerId)
						}}
						placeholder={t("settings.remote.devices.manualAddressesPlaceholder")}
						aria-label={t("settings.remote.devices.manualAddressesAria", { peer: peerLabel })}
						spellCheck={false}
						className="min-h-14 font-mono text-xs"
					/>
					{peerAddressError ? (
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{peerAddressError}
						</p>
					) : null}
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="submit"
							size="xs"
							variant="secondary"
							disabled={!canSave}
							className="cursor-pointer rounded-lg text-xs font-semibold"
						>
							{isSavingPeer
								? t("settings.remote.devices.savingAddressesButton")
								: t("settings.remote.devices.saveAddressesButton")}
						</Button>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={!canClear}
							onClick={() => {
								handleClearPeerAddresses(peer)
							}}
							className="cursor-pointer rounded-lg text-xs"
						>
							{t("settings.remote.devices.clearAddressesButton")}
						</Button>
					</div>
				</form>
			</div>
		)
	}

	const renderServerGrantList = (peer: RemotePairedPeer) => {
		if (serversQuery.isError) {
			return (
				<p role="alert" className="text-xs text-destructive">
					{getApiErrorMessage(serversQuery.error, t("settings.remote.devices.serversLoadError"))}
				</p>
			)
		}

		if (servers.length === 0) {
			return (
				<p className="text-xs text-muted-foreground">{t("settings.remote.devices.noServers")}</p>
			)
		}

		const peerLabel = peer.displayName ?? peer.peerId

		return (
			<div className="grid min-w-0 gap-2">
				{servers.map((server) => {
					const currentLevel = getGrantForServer(peer, server.id)
					return (
						<div
							key={server.id}
							className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/70 bg-background/60 px-2.5 py-2 sm:flex-row sm:items-center sm:justify-between"
						>
							<div className="min-w-0 flex-1">
								<p title={server.name} className="truncate text-xs font-medium text-foreground">
									{server.name}
								</p>
								<p
									title={server.id}
									className="truncate font-mono text-[10.5px] text-muted-foreground"
								>
									{server.id}
								</p>
							</div>
							<Select
								value={currentLevel}
								disabled={busy}
								onValueChange={(nextValue) => {
									if (!isRemoteGrantLevel(nextValue) || nextValue === currentLevel) {
										return
									}
									setGrant.mutate({
										peerId: peer.peerId,
										serverId: server.id,
										level: nextValue,
									})
								}}
							>
								<SelectTrigger
									aria-label={t("settings.remote.devices.grantAria", {
										server: server.name,
										peer: peerLabel,
									})}
									size="sm"
									className="w-full rounded-lg text-xs sm:w-auto sm:min-w-32 sm:shrink-0"
								>
									<SelectValue>{grantLabels[currentLevel]}</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{GRANT_LEVELS.map((level) => {
										return (
											<SelectItem key={level} value={level}>
												{grantLabels[level]}
											</SelectItem>
										)
									})}
								</SelectContent>
							</Select>
						</div>
					)
				})}
			</div>
		)
	}

	const renderDevicesBody = () => {
		if (peersQuery.isLoading) {
			return (
				<div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-foreground/2 px-4 py-7 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin text-primary" />
					<span>{t("settings.remote.devices.loading")}</span>
				</div>
			)
		}

		if (peersQuery.isError) {
			return (
				<div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-6 text-center">
					<p role="alert" className="text-xs font-medium wrap-anywhere text-destructive">
						{getApiErrorMessage(peersQuery.error, t("settings.remote.devices.loadError"))}
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							void peersQuery.refetch()
						}}
						className="cursor-pointer rounded-xl text-xs"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("common.retry")}</span>
					</Button>
				</div>
			)
		}

		if (peers.length === 0) {
			return (
				<div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-foreground/2 px-4 py-7 text-center">
					<Laptop className="size-5 text-muted-foreground" />
					<p className="text-xs font-semibold text-foreground">
						{t("settings.remote.devices.emptyTitle")}
					</p>
					<p className="max-w-sm text-[11.5px] leading-relaxed text-muted-foreground">
						{t("settings.remote.devices.emptyDescription")}
					</p>
				</div>
			)
		}

		return (
			<div className="grid min-w-0 grid-cols-1 gap-3">
				{peers.map((peer) => {
					const peerName = getRemotePeerDisplayName(peer)
					const lastContactText =
						peer.lastContactUnixMs !== null
							? t("settings.remote.devices.lastContact", {
									time: formatDateTime(peer.lastContactUnixMs, locale),
								})
							: t("settings.remote.devices.lastContactNever")

					return (
						<div
							key={peer.peerId}
							className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-border bg-foreground/3 p-3.5"
						>
							<div className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
								<div className="flex min-w-0 flex-1 flex-col gap-1">
									{editingNamePeerId === peer.peerId ? (
										<form
											onSubmit={(event) => {
												event.preventDefault()
												const trimmed = nameDraft.trim()
												setPeerDisplayName.mutate(
													{
														peerId: peer.peerId,
														displayName: trimmed.length > 0 ? trimmed : null,
													},
													{
														onSuccess: () => {
															setEditingNamePeerId(null)
														},
													},
												)
											}}
											className="flex min-w-0 items-center gap-1.5"
										>
											<Input
												type="text"
												value={nameDraft}
												maxLength={128}
												disabled={busy}
												onChange={(event) => {
													setNameDraft(event.target.value)
												}}
												placeholder={t("settings.remote.devices.displayNamePlaceholder")}
												className="h-7 min-w-0 flex-1 text-xs"
											/>
											<Button
												type="submit"
												size="icon-xs"
												disabled={busy}
												aria-label={t("common.save")}
												className="shrink-0 cursor-pointer rounded-lg"
											>
												<Check className="size-3.5" />
											</Button>
											<Button
												type="button"
												size="icon-xs"
												variant="ghost"
												disabled={busy}
												aria-label={t("common.cancel")}
												onClick={() => {
													setEditingNamePeerId(null)
												}}
												className="shrink-0 cursor-pointer rounded-lg"
											>
												<X className="size-3.5" />
											</Button>
										</form>
									) : (
										<p title={peerName} className="truncate text-sm font-semibold text-foreground">
											{peerName}
										</p>
									)}
									<code
										title={peer.peerId}
										className="block min-w-0 truncate font-mono text-[10.5px] text-muted-foreground"
									>
										{peer.peerId}
									</code>
									<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
										{peer.pairedAtUnixMs !== null ? (
											<span>
												{t("settings.remote.devices.pairedAt", {
													time: formatDateTime(peer.pairedAtUnixMs, locale),
												})}
											</span>
										) : null}
										<span>{lastContactText}</span>
									</div>
								</div>

								{editingNamePeerId !== peer.peerId ? (
									<div className="flex w-full shrink-0 items-center gap-1.5 sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-initial">
										<Button
											type="button"
											size="xs"
											variant="outline"
											disabled={busy}
											onClick={() => {
												setEditingNamePeerId(peer.peerId)
												setNameDraft(peer.displayName ?? "")
											}}
											className="cursor-pointer rounded-lg text-xs"
										>
											<Pencil className="size-3 shrink-0" />
											<span>{t("settings.remote.devices.renameButton")}</span>
										</Button>
										<Button
											type="button"
											size="xs"
											variant="destructive"
											disabled={busy}
											onClick={() => {
												setPeerToRevoke(peer)
											}}
											className="cursor-pointer rounded-lg text-xs"
										>
											<Trash2 className="size-3 shrink-0" />
											<span>{t("settings.remote.devices.revokeButton")}</span>
										</Button>
									</div>
								) : null}
							</div>

							{renderServerGrantList(peer)}

							<button
								type="button"
								aria-expanded={Boolean(expandedAddressesByPeer[peer.peerId])}
								onClick={() => {
									setExpandedAddressesByPeer((previous) => {
										return {
											...previous,
											[peer.peerId]: !previous[peer.peerId],
										}
									})
								}}
								className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/40 px-2.5 py-2 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground"
							>
								<span>{t("settings.remote.devices.recoveryAddressesLabel")}</span>
								<ChevronDown
									aria-hidden="true"
									className={cn(
										"size-3.5 shrink-0 transition-transform",
										expandedAddressesByPeer[peer.peerId] && "rotate-180",
									)}
								/>
							</button>

							{expandedAddressesByPeer[peer.peerId] ? renderPeerAddressesSection(peer) : null}
						</div>
					)
				})}
			</div>
		)
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={Laptop}
					title={t("settings.remote.devices.title")}
					description={t("settings.remote.devices.description")}
				/>
				{trustSummary ? (
					<span
						title={t("settings.remote.devices.grantRevision", {
							revision: trustSummary.grantRevision,
						})}
						className="w-fit max-w-full shrink-0 truncate rounded-full border border-border bg-foreground/5 px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground"
					>
						{t("settings.remote.devices.grantRevision", {
							revision: trustSummary.grantRevision,
						})}
					</span>
				) : null}
			</SettingsSectionCard.Header>

			<SettingsSectionCard.Body className="grid min-w-0 grid-cols-1 gap-3">
				<div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/8 px-3 py-2.5 text-[11.5px] leading-relaxed text-foreground">
					<ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
					<p>{t("settings.remote.devices.adminConsentWarning")}</p>
				</div>

				{trustSummary?.pendingPairing ? (
					<div className="flex items-start gap-2 rounded-xl border border-border bg-foreground/4 px-3 py-2 text-xs text-muted-foreground">
						<AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
						<p className="min-w-0 flex-1 break-all">
							{t("settings.remote.devices.pendingNotice", {
								peerId: trustSummary.pendingPairing.peerId,
							})}
						</p>
					</div>
				) : null}

				{renderDevicesBody()}

				{activeError && !peersQuery.isError ? (
					<p role="alert" className="text-xs wrap-anywhere text-destructive">
						{getApiErrorMessage(activeError, t("settings.remote.devices.updateError"))}
					</p>
				) : null}
			</SettingsSectionCard.Body>

			<Dialog
				open={peerToRevoke !== null}
				onOpenChange={(open) => {
					if (!open && !revokePeer.isPending) {
						revokePeer.reset()
						setPeerToRevoke(null)
					}
				}}
			>
				<DialogContent showCloseButton={!revokePeer.isPending}>
					<DialogHeader>
						<DialogTitle>{t("settings.remote.devices.revokeDialogTitle")}</DialogTitle>
						<DialogDescription className="break-all">
							{t("settings.remote.devices.revokeDialogDescription", {
								peerId: peerToRevoke?.peerId ?? "",
							})}
						</DialogDescription>
					</DialogHeader>
					{revokePeer.error ? (
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{getApiErrorMessage(revokePeer.error, t("settings.remote.devices.updateError"))}
						</p>
					) : null}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={revokePeer.isPending}
							onClick={() => {
								revokePeer.reset()
								setPeerToRevoke(null)
							}}
							className="cursor-pointer rounded-xl text-xs"
						>
							{t("common.cancel")}
						</Button>
						<Button
							type="button"
							variant="destructive"
							disabled={revokePeer.isPending}
							onClick={handleConfirmRevoke}
							className="cursor-pointer rounded-xl text-xs"
						>
							{revokePeer.isPending
								? t("settings.remote.devices.revoking")
								: t("settings.remote.devices.revokeConfirm")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</SettingsSectionCard>
	)
}

export default RemoteDevicesCard
