import { Link } from "@tanstack/react-router"
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import { useInstances, useLaunchInstance } from "@/features/play/api/instancesApi"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { getLocalServerAddress } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button, buttonVariants } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface ServerJoinDialogProps {
	server: ServerConfig
	ready: boolean
	onClose: () => void
}

const ServerJoinDialog = ({ server, ready, onClose }: ServerJoinDialogProps) => {
	const { t } = useTranslation()
	const instances = useInstances()
	const account = useActiveAccount()
	const launch = useLaunchInstance()
	const inFlight = useRef(false)

	const [pickedId, setPickedId] = useState<string | null>(null)

	const matching =
		instances.data?.filter((instance) => {
			return instance.loader !== "horizon" && instance.gameVersion === server.gameVersion
		}) ?? []
	const selected = matching.find((instance) => {
		return instance.id === (pickedId ?? matching[0]?.id)
	})
	const address = getLocalServerAddress(server.port)
	const canJoin = ready && !!selected && !!account.activeAccount && !launch.isPending

	const join = async () => {
		if (!canJoin || !selected || inFlight.current) {
			return
		}

		inFlight.current = true
		const runtime = useInstanceRuntimeStore.getState()
		runtime.setInitialLaunchProgress(selected.id, t("common.launching"))
		try {
			await launch.mutateAsync({
				instanceId: selected.id,
				quickPlay: { server: address, world: null },
			})
			onClose()
		} catch {
			runtime.clearLaunchProgress(selected.id)
		} finally {
			inFlight.current = false
		}
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !inFlight.current) {
					onClose()
				}
			}}
		>
			<DialogContent
				className="max-h-[calc(100dvh-var(--ingot-titlebar-height,0px)-2rem)]"
				showCloseButton={!launch.isPending}
			>
				<DialogHeader>
					<DialogTitle>
						{t("servers.join.title", { name: server.name, defaultValue: "Join {{name}}" })}
					</DialogTitle>
					<DialogDescription>
						{t("servers.join.choose", {
							defaultValue: "Choose a matching Java instance to connect to this server.",
						})}
					</DialogDescription>
				</DialogHeader>
				{instances.isPending && <p role="status">{t("common.loading")}</p>}
				{instances.isError && (
					<p role="alert">
						{getApiErrorMessage(
							instances.error,
							t("servers.join.loadFailed", { defaultValue: "Could not load your instances." }),
						)}
					</p>
				)}
				{account.isError && (
					<p role="alert">
						{getApiErrorMessage(
							account.error,
							t("servers.join.accountFailed", {
								defaultValue: "Could not load your active account.",
							}),
						)}
					</p>
				)}
				{!account.isLoading && !account.isError && !account.activeAccount && (
					<p className="text-muted-foreground">
						{t("servers.join.accountRequired", {
							defaultValue: "Select an active account to launch an instance.",
						})}
					</p>
				)}
				{instances.isSuccess && matching.length === 0 ? (
					<div className="flex flex-col items-start gap-2">
						<p className="text-muted-foreground">
							{t("servers.join.noMatch", {
								version: server.gameVersion,
								defaultValue: "No Java instance matches {{version}}.",
							})}
						</p>
						<Link to="/instances/new" className={buttonVariants({ variant: "outline" })}>
							{t("servers.join.createInstance", { defaultValue: "Create instance" })}
						</Link>
					</div>
				) : (
					matching.length > 0 && (
						<Select
							value={selected?.id ?? null}
							onValueChange={setPickedId}
							disabled={launch.isPending}
						>
							<SelectTrigger
								aria-label={t("servers.join.instance", { defaultValue: "Client instance" })}
								className="w-full min-w-0"
							>
								<SelectValue>{selected?.name}</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{matching.map((instance) => {
									return (
										<SelectItem key={instance.id} value={instance.id}>
											{instance.name}
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
					)
				)}
				{launch.isError && (
					<p role="alert">
						{getApiErrorMessage(
							launch.error,
							t("servers.join.failed", { defaultValue: "Could not launch the instance." }),
						)}
					</p>
				)}
				<Button
					disabled={!canJoin}
					type="button"
					onClick={() => {
						void join()
					}}
				>
					{launch.isPending ? t("common.launching") : t("common.join")}
				</Button>
			</DialogContent>
		</Dialog>
	)
}

export default ServerJoinDialog
