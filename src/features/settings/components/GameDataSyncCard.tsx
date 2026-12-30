import {
	Cloud,
	History,
	Layers,
	Palette,
	RefreshCw,
	Server,
	SlidersHorizontal,
	type LucideIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { useSetSyncSettings, useSyncSettings } from "@/features/settings/api/settingsApi"
import SettingsSectionCard from "@/features/settings/components/SettingsSectionCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"
import { DEFAULT_SYNC_PREFS, type SyncPrefs } from "@/shared/stores/useLauncherPrefsStore"
import { Button } from "@/shared/ui/button"
import { Switch } from "@/shared/ui/switch"

interface SyncItemDef {
	key: keyof SyncPrefs
	icon: LucideIcon
	iconClassName: string
	fileBadge: string
	titleKey:
		| "settings.general.sync.items.options.title"
		| "settings.general.sync.items.servers.title"
		| "settings.general.sync.items.resourcePacks.title"
		| "settings.general.sync.items.commandHistory.title"
		| "settings.general.sync.items.creativeHotbars.title"
	descriptionKey:
		| "settings.general.sync.items.options.description"
		| "settings.general.sync.items.servers.description"
		| "settings.general.sync.items.resourcePacks.description"
		| "settings.general.sync.items.commandHistory.description"
		| "settings.general.sync.items.creativeHotbars.description"
}

const SYNC_ITEMS: readonly SyncItemDef[] = [
	{
		key: "syncOptions",
		icon: SlidersHorizontal,
		iconClassName: "border-amber-500/25 bg-amber-500/12 text-amber-600 dark:text-amber-400",
		fileBadge: "options.txt",
		titleKey: "settings.general.sync.items.options.title",
		descriptionKey: "settings.general.sync.items.options.description",
	},
	{
		key: "syncServers",
		icon: Server,
		iconClassName: "border-emerald-500/25 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
		fileBadge: "servers.dat",
		titleKey: "settings.general.sync.items.servers.title",
		descriptionKey: "settings.general.sync.items.servers.description",
	},
	{
		key: "syncResourcePacks",
		icon: Layers,
		iconClassName: "border-sky-500/25 bg-sky-500/12 text-sky-600 dark:text-sky-400",
		fileBadge: "resourcepacks/",
		titleKey: "settings.general.sync.items.resourcePacks.title",
		descriptionKey: "settings.general.sync.items.resourcePacks.description",
	},
	{
		key: "syncCommandHistory",
		icon: History,
		iconClassName: "border-violet-500/25 bg-violet-500/12 text-violet-600 dark:text-violet-400",
		fileBadge: "command_history.txt",
		titleKey: "settings.general.sync.items.commandHistory.title",
		descriptionKey: "settings.general.sync.items.commandHistory.description",
	},
	{
		key: "syncCreativeHotbars",
		icon: Palette,
		iconClassName: "border-pink-500/25 bg-pink-500/12 text-pink-600 dark:text-pink-400",
		fileBadge: "hotbar.nbt",
		titleKey: "settings.general.sync.items.creativeHotbars.title",
		descriptionKey: "settings.general.sync.items.creativeHotbars.description",
	},
]

export interface GameDataSyncControlsProps {
	value: SyncPrefs
	onToggleKey: (key: keyof SyncPrefs, enabled: boolean) => void
	disabled?: boolean
}

export interface GameDataSyncCardProps {
	value?: SyncPrefs
	onToggleKey?: (key: keyof SyncPrefs, enabled: boolean) => void
	disabled?: boolean
}

export const GameDataSyncControls = ({
	value,
	onToggleKey,
	disabled = false,
}: GameDataSyncControlsProps) => {
	const { t } = useTranslation()

	return (
		<div className="flex flex-col divide-y divide-border/60 rounded-xl border border-border bg-foreground/3">
			{SYNC_ITEMS.map((item) => {
				const Icon = item.icon
				const isEnabled = value[item.key]

				return (
					<div
						key={item.key}
						className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1.5 px-3 py-2.5 @sm:gap-x-3 @sm:gap-y-0.5 @sm:px-3.5"
					>
						<div
							className={cn(
								"flex size-8 shrink-0 items-center justify-center rounded-lg border @sm:row-span-2",
								item.iconClassName,
							)}
						>
							<Icon className="size-4" />
						</div>

						<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
							<p className="min-w-0 text-[12.5px] font-medium text-foreground">
								{t(item.titleKey)}
							</p>
							<span className="hidden rounded-md border border-border bg-foreground/5 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground @sm:inline-flex">
								{item.fileBadge}
							</span>
						</div>

						<div className="flex shrink-0 items-center gap-2.5 @sm:row-span-2">
							<Cloud
								aria-hidden="true"
								className={cn(
									"hidden size-4 transition-colors @sm:block",
									isEnabled ? "text-primary/80" : "text-muted-foreground/45",
								)}
							/>
							<Switch
								checked={isEnabled}
								disabled={disabled}
								onCheckedChange={(checked) => {
									onToggleKey(item.key, checked)
								}}
								aria-label={t(item.titleKey)}
							/>
						</div>

						<div className="col-span-3 flex min-w-0 flex-col gap-1 @sm:col-span-1 @sm:col-start-2">
							<span className="w-fit rounded-md border border-border bg-foreground/5 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground @sm:hidden">
								{item.fileBadge}
							</span>
							<p className="text-[11px] leading-relaxed text-muted-foreground">
								{t(item.descriptionKey)}
							</p>
						</div>
					</div>
				)
			})}
		</div>
	)
}

interface GlobalGameDataSyncCardProps {
	disabled: boolean
}

const GlobalGameDataSyncCard = ({ disabled }: GlobalGameDataSyncCardProps) => {
	const { t } = useTranslation()
	const syncQuery = useSyncSettings()
	const updateSync = useSetSyncSettings()

	const savedSync = syncQuery.data
	const syncSettings: SyncPrefs = savedSync
		? {
				syncOptions: savedSync.syncOptions,
				syncServers: savedSync.syncServers,
				syncResourcePacks: savedSync.syncResourcePacks,
				syncCommandHistory: savedSync.syncCommandHistory,
				syncCreativeHotbars: savedSync.syncCreativeHotbars,
			}
		: DEFAULT_SYNC_PREFS
	const controlsDisabled =
		disabled || syncQuery.isPending || syncQuery.isError || updateSync.isPending
	const activeError = updateSync.error ?? syncQuery.error

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={RefreshCw}
					title={t("settings.general.sync.title")}
					description={t("settings.general.sync.description")}
				/>
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body className="flex flex-col gap-3">
				<GameDataSyncControls
					value={syncSettings}
					onToggleKey={(key, enabled) => {
						if (!savedSync) {
							return
						}
						updateSync.mutate({
							...savedSync,
							[key]: enabled,
						})
					}}
					disabled={controlsDisabled}
				/>
				{activeError ? (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{getApiErrorMessage(activeError, t("common.unknownError"))}
						</p>
						{syncQuery.isError ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								onClick={() => {
									void syncQuery.refetch()
								}}
							>
								{t("common.retry")}
							</Button>
						) : null}
					</div>
				) : null}
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

const GameDataSyncCard = ({ value, onToggleKey, disabled = false }: GameDataSyncCardProps) => {
	const { t } = useTranslation()

	if (value === undefined || onToggleKey === undefined) {
		return <GlobalGameDataSyncCard disabled={disabled} />
	}

	return (
		<SettingsSectionCard>
			<SettingsSectionCard.Header>
				<SettingsSectionCard.Heading
					icon={RefreshCw}
					title={t("settings.general.sync.title")}
					description={t("settings.general.sync.description")}
				/>
			</SettingsSectionCard.Header>
			<SettingsSectionCard.Body>
				<GameDataSyncControls value={value} onToggleKey={onToggleKey} disabled={disabled} />
			</SettingsSectionCard.Body>
		</SettingsSectionCard>
	)
}

export default GameDataSyncCard
