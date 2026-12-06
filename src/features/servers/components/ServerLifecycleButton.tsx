import { useIsMutating } from "@tanstack/react-query"
import { Play, Square } from "lucide-react"
import { useTranslation } from "react-i18next"
import {
	serverLifecycleFilter,
	useServerLifecycleActions,
} from "@/features/servers/hooks/useServerLifecycleActions"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { Button } from "@/shared/ui/button"

interface ServerLifecycleButtonProps {
	serverId: string
	status: ServerRuntimeStatus
	stopSleeping?: boolean
}

const ServerLifecycleButton = ({
	serverId,
	status,
	stopSleeping = false,
}: ServerLifecycleButtonProps) => {
	const { t } = useTranslation()
	const changeServerState = useServerLifecycleActions()
	const pending = useIsMutating(serverLifecycleFilter(serverId)) > 0

	const running = status === "running" || (stopSleeping && status === "sleeping")
	const canStart = status === "stopped" || status === "sleeping"
	const canChangeState = running || canStart
	let label = t("servers.start")
	if (running) {
		label = t("common.stop")
	} else if (status === "sleeping") {
		label = t("servers.wake")
	}
	const actionLabel = pending ? t("servers.changingState") : label
	const Icon = running ? Square : Play

	return (
		<Button
			type="button"
			size="sm"
			className="min-h-11 max-w-full min-w-11 whitespace-normal pointer-fine:min-h-0"
			variant={running ? "outline" : "default"}
			disabled={!canChangeState || pending}
			onClick={() => {
				void changeServerState(serverId, running ? "stop" : "start")
			}}
		>
			<Icon aria-hidden="true" />
			{actionLabel}
		</Button>
	)
}

export default ServerLifecycleButton
