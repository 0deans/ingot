import { useNavigate } from "@tanstack/react-router"
import {
	Copy,
	Download,
	FolderOpen,
	Gamepad2,
	Globe2,
	LayoutGrid,
	type LucideIcon,
	Monitor,
	MoreVertical,
	Package,
	Play,
	Settings,
	Square,
	Terminal,
	Trash2,
	X,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, ShortcutLocation } from "@/bindings"
import {
	useCancelLaunch,
	useCreateInstanceShortcut,
	useDuplicateInstance,
	useKillInstance,
	useOpenInstanceFolder,
} from "@/features/play/api/instancesApi"
import { useInstanceCardActions } from "@/features/play/components/InstanceCardActionsContext"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import { useBreakpoint } from "@/features/shell/hooks/useBreakpoint"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import { toast } from "@/shared/ui/sonner"

interface InstanceCardMenuProps {
	instance: InstanceConfig
	isRunning: boolean
	isLaunching: boolean
	runningCount: number
}

type ShortcutLabelKey =
	| "play.contextMenu.shortcutDesktop"
	| "play.contextMenu.shortcutApplications"
	| "play.contextMenu.shortcutSteam"

interface ShortcutOption {
	location: ShortcutLocation
	icon: LucideIcon
	labelKey: ShortcutLabelKey
}

const SHORTCUT_OPTIONS: readonly ShortcutOption[] = [
	{
		location: "desktop",
		icon: Monitor,
		labelKey: "play.contextMenu.shortcutDesktop",
	},
	{
		location: "applicationsMenu",
		icon: LayoutGrid,
		labelKey: "play.contextMenu.shortcutApplications",
	},
	{
		location: "steam",
		icon: Gamepad2,
		labelKey: "play.contextMenu.shortcutSteam",
	},
]

interface ShortcutMenuItemsProps {
	instanceId: string
	onCreateShortcut: (location: ShortcutLocation) => void
}

const ShortcutMenuItems = ({ instanceId, onCreateShortcut }: ShortcutMenuItemsProps) => {
	const { t } = useTranslation()

	return (
		<>
			{SHORTCUT_OPTIONS.map((option) => {
				const Icon = option.icon
				return (
					<DropdownMenuItem
						key={`${instanceId}-${option.location}`}
						onClick={() => {
							onCreateShortcut(option.location)
						}}
					>
						<Icon className="size-3.5" />
						<span>{t(option.labelKey)}</span>
					</DropdownMenuItem>
				)
			})}
		</>
	)
}

const InstanceCardMenu = ({
	instance,
	isRunning,
	isLaunching,
	runningCount,
}: InstanceCardMenuProps) => {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const breakpoint = useBreakpoint()
	const actions = useInstanceCardActions()
	const { mutate: mutateCancelLaunch } = useCancelLaunch()
	const { mutate: mutateKill } = useKillInstance()
	const { mutate: mutateDuplicate } = useDuplicateInstance()
	const { mutate: mutateOpenFolder } = useOpenInstanceFolder()
	const { mutate: mutateCreateShortcut } = useCreateInstanceShortcut()

	const isMobile = breakpoint === "mobile"
	const isAndroid = isAndroidApp()

	const handleCancelLaunch = () => {
		useInstanceRuntimeStore.getState().clearLaunchProgress(instance.id)
		mutateCancelLaunch(instance.id, {
			onError: (err) => {
				toast.error(t("instanceDetail.stopError"), {
					description: getApiErrorMessage(err, t("instanceDetail.stopError")),
				})
			},
		})
	}

	const handleDuplicate = () => {
		mutateDuplicate(
			{
				instanceId: instance.id,
				name: t("play.contextMenu.copySuffix", { name: instance.name }),
				includeWorlds: true,
			},
			{
				onSuccess: () => {
					toast.success(t("instanceDetail.duplicateSuccess"))
				},
				onError: (err) => {
					toast.error(t("instanceDetail.duplicateError"), {
						description: getApiErrorMessage(err, t("instanceDetail.duplicateError")),
					})
				},
			},
		)
	}

	const handleCreateShortcut = (location: ShortcutLocation) => {
		mutateCreateShortcut({ instanceId: instance.id, location })
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={t("play.contextMenu.actionsAria", { name: instance.name })}
						onClick={(e) => {
							e.stopPropagation()
						}}
						onDoubleClick={(e) => {
							e.stopPropagation()
						}}
						className="size-8 rounded-lg text-muted-foreground hover:text-foreground md:size-6"
					/>
				}
			>
				<MoreVertical className="size-3.5" />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				sideOffset={6}
				collisionPadding={12}
				className="w-max max-w-[calc(100vw-2rem)] min-w-52"
				onClick={(e) => {
					e.stopPropagation()
				}}
			>
				{!(isAndroid && isRunning) ? (
					<DropdownMenuItem
						onClick={() => {
							actions.onLaunch(instance)
						}}
					>
						<Play className="size-3.5 fill-current text-primary" />
						<span>{isRunning ? t("play.launchBar.launchAnother") : t("common.launch")}</span>
					</DropdownMenuItem>
				) : null}

				{isLaunching ? (
					<DropdownMenuItem onClick={handleCancelLaunch}>
						<X className="size-3.5 text-amber-500 dark:text-amber-400" />
						<span>{t("play.contextMenu.cancelLaunch")}</span>
					</DropdownMenuItem>
				) : null}

				{isRunning ? (
					<DropdownMenuItem
						onClick={() => {
							mutateKill(instance.id, {
								onError: (err) => {
									toast.error(t("instanceDetail.stopError"), {
										description: getApiErrorMessage(err, t("instanceDetail.stopError")),
									})
								},
							})
						}}
					>
						<Square className="size-3.5 fill-current text-rose-500 dark:text-rose-400" />
						<span>
							{runningCount > 1
								? t("play.launchBar.stopAll", { count: runningCount })
								: t("play.contextMenu.stopProcess")}
						</span>
					</DropdownMenuItem>
				) : null}

				<DropdownMenuItem
					onClick={() => {
						void navigate({
							to: "/instances/$instanceId/mods",
							params: { instanceId: instance.id },
						})
					}}
				>
					<Package className="size-3.5" />
					<span>{t("play.contextMenu.manage")}</span>
				</DropdownMenuItem>

				<DropdownMenuItem
					onClick={() => {
						void navigate({
							to: "/instances/$instanceId/worlds",
							params: { instanceId: instance.id },
						})
					}}
				>
					<Globe2 className="size-3.5" />
					<span>{t("instanceDetail.tabs.worlds")}</span>
				</DropdownMenuItem>

				{isRunning || isLaunching ? (
					<DropdownMenuItem
						onClick={() => {
							void navigate({
								to: "/instances/$instanceId/logs",
								params: { instanceId: instance.id },
							})
						}}
					>
						<Terminal className="size-3.5 text-primary" />
						<span>{t("play.contextMenu.viewLogs")}</span>
					</DropdownMenuItem>
				) : null}

				<DropdownMenuItem
					onClick={() => {
						void navigate({
							to: "/instances/$instanceId/settings",
							params: { instanceId: instance.id },
						})
					}}
				>
					<Settings className="size-3.5" />
					<span>{t("instanceDetail.tabs.settings")}</span>
				</DropdownMenuItem>

				{!isAndroid ? (
					<DropdownMenuItem
						onClick={() => {
							void navigate({
								to: "/instances/$instanceId/export",
								params: { instanceId: instance.id },
							})
						}}
					>
						<Download className="size-3.5" />
						<span>{t("play.contextMenu.exportInstance")}</span>
					</DropdownMenuItem>
				) : null}

				{!isAndroid ? <DropdownMenuSeparator /> : null}

				{!isAndroid ? (
					<>
						<DropdownMenuItem
							onClick={() => {
								mutateOpenFolder(instance.id)
							}}
						>
							<FolderOpen className="size-3.5" />
							<span>{t("play.contextMenu.openFolder")}</span>
						</DropdownMenuItem>

						{isMobile ? (
							<DropdownMenuGroup>
								<DropdownMenuLabel className="text-[11px] text-muted-foreground">
									{t("play.contextMenu.createShortcut")}
								</DropdownMenuLabel>
								<ShortcutMenuItems
									instanceId={instance.id}
									onCreateShortcut={handleCreateShortcut}
								/>
							</DropdownMenuGroup>
						) : (
							<DropdownMenuSub>
								<DropdownMenuSubTrigger>
									<Monitor className="size-3.5" />
									<span>{t("play.contextMenu.createShortcut")}</span>
								</DropdownMenuSubTrigger>
								<DropdownMenuSubContent>
									<ShortcutMenuItems
										instanceId={instance.id}
										onCreateShortcut={handleCreateShortcut}
									/>
								</DropdownMenuSubContent>
							</DropdownMenuSub>
						)}
					</>
				) : null}

				<DropdownMenuItem onClick={handleDuplicate}>
					<Copy className="size-3.5" />
					<span>{t("play.contextMenu.duplicate")}</span>
				</DropdownMenuItem>

				<DropdownMenuSeparator />

				<DropdownMenuItem
					variant="destructive"
					disabled={isRunning || isLaunching}
					onClick={() => {
						actions.onDelete(instance)
					}}
				>
					<Trash2 className="size-3.5" />
					<span>{t("common.delete")}</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

export default InstanceCardMenu
