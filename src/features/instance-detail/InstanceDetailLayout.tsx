import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router"
import { AlertTriangle, Globe2, Package, Settings, Terminal, type LucideIcon } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ShortcutLocation } from "@/bindings"
import { useInstanceVersionTransactionStatus } from "@/features/instance-detail/api/instanceVersionChangeApi"
import InstanceHeader from "@/features/instance-detail/components/InstanceHeader"
import {
	useCreateInstanceShortcut,
	useDeleteInstance,
	useDuplicateInstance,
	useOpenInstanceFolder,
} from "@/features/play/api/instancesApi"
import DeleteInstanceDialog from "@/features/play/components/DeleteInstanceDialog"
import {
	useInstanceById,
	useIsInstanceLaunching,
	useIsInstanceRunning,
} from "@/features/play/hooks/useInstanceRuntime"
import { getApiErrorMessage } from "@/shared/api/apiError"
import NotFoundView from "@/shared/components/errors/NotFoundView"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import RouteNavTabs, { type RouteNavTabItem } from "@/shared/components/motion/RouteNavTabs"
import { toast } from "@/shared/ui/sonner"

interface InstanceDetailLayoutProps {
	instanceId: string
}

type InstanceTabSuffix = "mods" | "worlds" | "logs" | "settings"

interface InstanceTabItem {
	to:
		| "/instances/$instanceId/mods"
		| "/instances/$instanceId/worlds"
		| "/instances/$instanceId/logs"
		| "/instances/$instanceId/settings"
	suffix: InstanceTabSuffix
	matchSuffixes: readonly string[]
	labelKey:
		| "instanceDetail.tabs.content"
		| "instanceDetail.tabs.worlds"
		| "instanceDetail.tabs.logs"
		| "instanceDetail.tabs.settings"
	icon: LucideIcon
}

const INSTANCE_TABS: readonly InstanceTabItem[] = [
	{
		to: "/instances/$instanceId/mods",
		suffix: "mods",
		matchSuffixes: ["mods"],
		labelKey: "instanceDetail.tabs.content",
		icon: Package,
	},
	{
		to: "/instances/$instanceId/worlds",
		suffix: "worlds",
		matchSuffixes: ["worlds"],
		labelKey: "instanceDetail.tabs.worlds",
		icon: Globe2,
	},
	{
		to: "/instances/$instanceId/logs",
		suffix: "logs",
		matchSuffixes: ["logs"],
		labelKey: "instanceDetail.tabs.logs",
		icon: Terminal,
	},
	{
		to: "/instances/$instanceId/settings",
		suffix: "settings",
		matchSuffixes: ["settings", "version", "export"],
		labelKey: "instanceDetail.tabs.settings",
		icon: Settings,
	},
]

const InstanceDetailSkeleton = () => {
	return (
		<div className="@container mx-auto flex w-full max-w-6xl animate-pulse flex-col">
			<div className="flex h-18.5 items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3.5 @md:p-4 @xl:p-5">
				<div className="flex items-center gap-3">
					<div className="size-8 rounded-xl bg-foreground/8" />
					<div className="size-10 rounded-xl bg-foreground/8" />
					<div className="space-y-2">
						<div className="h-4 w-40 rounded-md bg-foreground/8" />
						<div className="h-3 w-56 rounded-md bg-foreground/6" />
					</div>
				</div>
				<div className="h-8 w-24 rounded-xl bg-foreground/8" />
			</div>
			<div className="mt-4 h-11 w-72 rounded-xl border border-border bg-sidebar/80 md:h-9" />
		</div>
	)
}

const InstanceDetailLayout = ({ instanceId }: InstanceDetailLayoutProps) => {
	const { t } = useTranslation()
	const navigate = useNavigate()

	const pathname = useRouterState({
		select: (state) => {
			return state.location.pathname
		},
	})

	const { instance, isLoading } = useInstanceById(instanceId)
	const isRunning = useIsInstanceRunning(instanceId)
	const isLaunching = useIsInstanceLaunching(instanceId)
	const versionTxQuery = useInstanceVersionTransactionStatus(instanceId)
	const openFolderMutation = useOpenInstanceFolder()
	const createShortcutMutation = useCreateInstanceShortcut()
	const duplicateMutation = useDuplicateInstance()
	const deleteMutation = useDeleteInstance()

	const [confirmDelete, setConfirmDelete] = useState(false)

	const handleOpenFolder = useCallback(() => {
		openFolderMutation.mutate(instanceId, {
			onError: (err) => {
				toast.error(t("instanceDetail.openFolderError"), {
					description: getApiErrorMessage(err, t("instanceDetail.openFolderError")),
				})
			},
		})
	}, [instanceId, openFolderMutation, t])

	const handleCreateShortcut = useCallback(
		(location: ShortcutLocation) => {
			createShortcutMutation.mutate(
				{ instanceId, location },
				{
					onSuccess: () => {
						toast.success(t("instanceDetail.shortcutCreated"))
					},
					onError: (err) => {
						toast.error(t("instanceDetail.shortcutError"), {
							description: getApiErrorMessage(err, t("instanceDetail.shortcutError")),
						})
					},
				},
			)
		},
		[createShortcutMutation, instanceId, t],
	)

	const handleDuplicate = useCallback(() => {
		if (!instance) {
			return
		}
		duplicateMutation.mutate(
			{
				instanceId,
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
	}, [duplicateMutation, instance, instanceId, t])

	const handleConfirmDelete = useCallback(() => {
		deleteMutation.mutate(instanceId, {
			onSuccess: () => {
				setConfirmDelete(false)
				void navigate({ to: "/" })
			},
			onError: (err) => {
				toast.error(t("instanceDetail.deleteError"), {
					description: getApiErrorMessage(err, t("instanceDetail.deleteError")),
				})
			},
		})
	}, [deleteMutation, instanceId, navigate, t])

	const normalizedPath =
		pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname

	const tabItems = useMemo<RouteNavTabItem[]>(() => {
		return INSTANCE_TABS.map((tab) => {
			const isActive = tab.matchSuffixes.some((suffix) => {
				return normalizedPath === `/instances/${instanceId}/${suffix}`
			})
			return {
				key: tab.suffix,
				label: t(tab.labelKey),
				icon: tab.icon,
				isActive,
				link: { to: tab.to, params: { instanceId } },
			}
		})
	}, [instanceId, normalizedPath, t])

	const activeSubRouteKey = normalizedPath.split("/")[3] ?? "mods"

	if (isLoading) {
		return <InstanceDetailSkeleton />
	}

	if (!instance) {
		return <NotFoundView />
	}

	const isVersionTxIncomplete = Boolean(versionTxQuery.data?.isIncomplete)
	const showVersionIncompleteBanner = isVersionTxIncomplete && activeSubRouteKey !== "version"

	return (
		<div className="@container mx-auto flex w-full max-w-6xl flex-col">
			<InstanceHeader
				instance={instance}
				isRunning={isRunning}
				isLaunching={isLaunching}
				isDuplicating={duplicateMutation.isPending}
				onOpenFolder={handleOpenFolder}
				onCreateShortcut={handleCreateShortcut}
				onDuplicate={handleDuplicate}
				onDelete={() => {
					setConfirmDelete(true)
				}}
			/>

			<DeleteInstanceDialog
				instance={instance}
				open={confirmDelete}
				isPending={deleteMutation.isPending}
				onOpenChange={setConfirmDelete}
				onConfirm={handleConfirmDelete}
			/>

			<AnimatedCollapse show={showVersionIncompleteBanner} innerClassName="pt-3">
				<div className="flex flex-col gap-2.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs @lg:flex-row @lg:items-center @lg:justify-between">
					<div className="flex min-w-0 flex-1 items-start gap-2.5 text-amber-700 dark:text-amber-300">
						<AlertTriangle className="mt-0.5 size-4 shrink-0" />
						<span className="font-medium">{t("instanceDetail.versionIncompleteBanner")}</span>
					</div>
					<Link
						to="/instances/$instanceId/version"
						params={{ instanceId }}
						className="inline-flex h-8 w-full shrink-0 items-center justify-center rounded-lg border border-amber-500/35 bg-background/80 px-3 text-xs font-semibold whitespace-nowrap text-foreground transition-colors hover:bg-background @lg:w-auto"
					>
						{t("instanceDetail.reviewRecovery")}
					</Link>
				</div>
			</AnimatedCollapse>

			<div className="mt-4">
				<RouteNavTabs
					ariaLabel={t("instanceDetail.sectionsAria")}
					layoutId="instance-detail-tab"
					items={tabItems}
					className="w-fit max-w-full"
				/>
			</div>

			<div className="mt-4">
				<Outlet />
			</div>
		</div>
	)
}

export default InstanceDetailLayout
