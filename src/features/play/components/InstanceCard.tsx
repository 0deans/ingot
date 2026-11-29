import { useNavigate, useRouter } from "@tanstack/react-router"
import { memo, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import type { InstanceConfig } from "@/bindings"
import { useCancelLaunch } from "@/features/play/api/instancesApi"
import InstanceCardFooter from "@/features/play/components/InstanceCardFooter"
import InstanceCardMenu from "@/features/play/components/InstanceCardMenu"
import InstanceIcon from "@/features/play/components/InstanceIcon"
import PlayCard from "@/features/play/components/PlayCard"
import {
	useInstanceLaunchProgress,
	useInstanceRuntimeStore,
	useRunningInstanceList,
} from "@/features/play/hooks/useInstanceRuntime"
import {
	getColorTagDefinition,
	getLoaderEngine,
	getLoaderLabel,
} from "@/features/play/instanceModel"
import { ENGINE_LABEL_KEYS, type InstanceEngine } from "@/features/play/types"

interface InstanceCardProps {
	instance: InstanceConfig
}

const ENGINE_BADGE_CLASS: Record<InstanceEngine, string> = {
	Horizon: "border-rose-500/30 bg-rose-500/15 text-rose-600 dark:text-rose-300",
	Bedrock: "border-cyan-500/30 bg-cyan-500/15 text-cyan-700 dark:text-cyan-300",
	Java: "border-primary/30 bg-primary/15 text-primary",
}

const formatUptime = (startedAt: number): string => {
	const startedMs = startedAt < 1_000_000_000_000 ? startedAt * 1000 : startedAt
	if (!Number.isFinite(startedMs) || startedMs <= 0) {
		return "00:00"
	}
	const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startedMs) / 1000))
	const hours = Math.floor(elapsedSeconds / 3600)
	const minutes = Math.floor((elapsedSeconds % 3600) / 60)
	const seconds = elapsedSeconds % 60
	const mm = String(minutes).padStart(2, "0")
	const ss = String(seconds).padStart(2, "0")
	if (hours > 0) {
		return `${String(hours).padStart(2, "0")}:${mm}:${ss}`
	}
	return `${mm}:${ss}`
}

const useInstanceUptime = (startedAt: number | null): string => {
	const [uptime, setUptime] = useState(() => {
		return startedAt !== null ? formatUptime(startedAt) : "00:00"
	})

	useEffect(() => {
		if (startedAt === null) {
			return
		}
		const interval = window.setInterval(() => {
			setUptime(formatUptime(startedAt))
		}, 1000)
		return () => {
			window.clearInterval(interval)
		}
	}, [startedAt])

	return uptime
}

const InstanceCardBase = ({ instance }: InstanceCardProps) => {
	const { t } = useTranslation()
	const router = useRouter()
	const navigate = useNavigate()
	const { mutate: mutateCancelLaunch } = useCancelLaunch()
	const { isSelected, setSelectedInstanceId } = useInstanceRuntimeStore(
		useShallow((state) => {
			return {
				isSelected: state.selectedInstanceId === instance.id,
				setSelectedInstanceId: state.setSelectedInstanceId,
			}
		}),
	)
	const runningList = useRunningInstanceList(instance.id)
	const progress = useInstanceLaunchProgress(instance.id)

	const runningInfo = runningList[0] ?? null
	const runningCount = runningList.length
	const uptime = useInstanceUptime(runningInfo?.startedAt ?? null)

	const isRunning = runningCount > 0 || runningInfo !== null
	const isLaunching = progress !== null
	const tagStyle = getColorTagDefinition(instance.colorTag)
	const engine = getLoaderEngine(instance.loader)
	const loaderLabel = getLoaderLabel(instance.loader)

	const preloadDetails = () => {
		void router.preloadRoute({
			to: "/instances/$instanceId/mods",
			params: { instanceId: instance.id },
		})
	}

	const handleSelect = () => {
		setSelectedInstanceId(instance.id)
		preloadDetails()
	}

	const handleOpenDetails = () => {
		void navigate({
			to: "/instances/$instanceId/mods",
			params: { instanceId: instance.id },
		})
	}

	const handleCancelLaunch = () => {
		useInstanceRuntimeStore.getState().clearLaunchProgress(instance.id)
		mutateCancelLaunch(instance.id)
	}

	return (
		<PlayCard
			isSelected={isSelected}
			ariaLabel={t("play.card.selectAria", { name: instance.name })}
			borderHoverClass={tagStyle.borderHoverClass}
			activeRingClass={tagStyle.activeRingClass}
			onSelect={handleSelect}
			onActivateSelected={handleOpenDetails}
			onDoubleClick={handleOpenDetails}
			onHoverOrFocus={preloadDetails}
		>
			<PlayCard.Header>
				<PlayCard.Identity>
					<InstanceIcon icon={instance.icon} loader={instance.loader} size={18} />
					<PlayCard.Title>{instance.name}</PlayCard.Title>
				</PlayCard.Identity>
				<PlayCard.Actions>
					{isRunning ? (
						<span className="flex h-4 items-center gap-1 rounded border border-primary/30 bg-primary/20 px-1.5 font-mono text-[9px] leading-none text-primary uppercase">
							<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
							{runningCount > 1 ? `${runningCount}× • ${uptime}` : uptime}
						</span>
					) : null}
					<InstanceCardMenu
						instance={instance}
						isRunning={isRunning}
						isLaunching={isLaunching}
						runningCount={runningCount}
					/>
				</PlayCard.Actions>
			</PlayCard.Header>

			<PlayCard.Meta>
				<PlayCard.Badge className={ENGINE_BADGE_CLASS[engine]}>
					{t(ENGINE_LABEL_KEYS[engine])}
				</PlayCard.Badge>
				<PlayCard.Subtitle>
					{loaderLabel} • {instance.gameVersion}
				</PlayCard.Subtitle>
			</PlayCard.Meta>

			<PlayCard.Footer>
				<InstanceCardFooter
					progress={progress}
					totalPlayTimeSeconds={instance.totalPlayTimeSeconds}
					lastPlayed={instance.lastPlayed}
					onCancelLaunch={handleCancelLaunch}
				/>
			</PlayCard.Footer>
		</PlayCard>
	)
}

InstanceCardBase.displayName = "InstanceCard"
const InstanceCard = memo(InstanceCardBase)

export default InstanceCard
