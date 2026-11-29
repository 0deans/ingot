import { Globe } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import BackupSnapshotModal from "@/features/worlds/components/BackupSnapshotModal"
import WorldCard, { type WorldSave } from "@/features/worlds/components/WorldCard"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { useInstancesStore } from "@/shared/stores/useInstancesStore"
import { useLauncherPrefsStore } from "@/shared/stores/useLauncherPrefsStore"
import { useProcessStore } from "@/shared/stores/useProcessStore"

type GameModeFilter = "all" | "Survival" | "Creative" | "Hardcore"

const WORLD_SAVES: WorldSave[] = []

const WorldsPage = () => {
	const { t } = useTranslation()
	const selectOrCreateByName = useInstancesStore((s) => {
		return s.selectOrCreateByName
	})
	const launchInstance = useProcessStore((s) => {
		return s.launchInstance
	})
	const { activeAccount } = useActiveAccount()
	const ramGb = useLauncherPrefsStore((s) => {
		return s.ramGb
	})

	const [modeFilter, setModeFilter] = useState<GameModeFilter>("all")
	const [backupWorld, setBackupWorld] = useState<WorldSave | null>(null)

	const modeOptions: SegmentedOption<GameModeFilter>[] = useMemo(() => {
		return [
			{ value: "all", label: t("worlds.modes.all") },
			{ value: "Survival", label: t("worlds.modes.survival") },
			{ value: "Creative", label: t("worlds.modes.creative") },
			{ value: "Hardcore", label: t("worlds.modes.hardcore") },
		]
	}, [t])

	const filteredWorlds = useMemo(() => {
		if (modeFilter === "all") {
			return WORLD_SAVES
		}
		return WORLD_SAVES.filter((world) => {
			return world.mode === modeFilter
		})
	}, [modeFilter])

	const handleLaunchWorld = (world: WorldSave) => {
		selectOrCreateByName({
			name: world.instanceName,
			version: world.version,
			loader: world.loader,
			engine: world.engine,
			colorTag: world.engine === "Horizon" ? "rose" : "emerald",
		})
		const { instances, selectedId } = useInstancesStore.getState()
		const targetInstance = instances.find((inst) => {
			return inst.id === selectedId
		})
		if (targetInstance) {
			launchInstance({
				instance: targetInstance,
				username: activeAccount?.username ?? t("common.defaultPlayerName"),
				ramGb,
			})
		}
	}

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h1 className="text-lg font-semibold tracking-tight text-foreground">
						{t("worlds.title")}
					</h1>
					<p className="text-[12px] text-muted-foreground">{t("worlds.subtitle")}</p>
				</div>
				<SegmentedControl
					layoutId="worlds-mode-filter"
					options={modeOptions}
					value={modeFilter}
					onChange={setModeFilter}
					tone="emerald"
				/>
			</div>

			{filteredWorlds.length === 0 ? (
				<div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-card p-10 text-center">
					<Globe className="size-8 text-muted-foreground/60" />
					<p className="text-sm font-medium text-foreground">
						{t("worlds.emptyTitle")}
					</p>
					<p className="text-xs text-muted-foreground">
						{t(
							"worlds.emptyDescription")}
					</p>
				</div>
			) : (
				<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
					{filteredWorlds.map((world) => {
						return (
							<WorldCard
								key={world.id}
								world={world}
								onPlay={handleLaunchWorld}
								onBackup={setBackupWorld}
							/>
						)
					})}
				</div>
			)}

			<BackupSnapshotModal
				world={backupWorld}
				onClose={() => {
					setBackupWorld(null)
				}}
			/>
		</div>
	)
}

export default WorldsPage
