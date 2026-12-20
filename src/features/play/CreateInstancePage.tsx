import { getRouteApi, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router"
import { ArrowLeft } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceConfig, ImportReport } from "@/bindings"
import CreateInstanceFormPanel from "@/features/play/components/CreateInstanceFormPanel"
import ImportInstancePanel from "@/features/play/components/ImportInstancePanel"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

type CreateInstanceTab = "create" | "import"

const newInstanceRouteApi = getRouteApi("/instances/new")

const CreateInstancePage = () => {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const routeNavigate = newInstanceRouteApi.useNavigate()
	const search = newInstanceRouteApi.useSearch()
	const router = useRouter()
	const canGoBack = useCanGoBack()
	const isAndroid = isAndroidApp()

	const [tabOverride, setTabOverride] = useState<CreateInstanceTab | null>(null)
	const activeTab: CreateInstanceTab = isAndroid
		? "create"
		: (tabOverride ?? search.tab ?? "create")

	const tabOptions = useMemo<SegmentedOption<CreateInstanceTab>[]>(() => {
		return [
			{
				value: "create",
				label: t("instances.newPage.tabs.create"),
			},
			{
				value: "import",
				label: t("instances.newPage.tabs.import"),
			},
		]
	}, [t])

	const handleTabChange = useCallback(
		(nextTab: CreateInstanceTab) => {
			setTabOverride(nextTab)
			void routeNavigate({
				search: { tab: nextTab },
				replace: true,
			})
		},
		[routeNavigate],
	)

	const handleBack = useCallback(() => {
		if (canGoBack) {
			router.history.back()
			return
		}
		void navigate({ to: "/" })
	}, [canGoBack, navigate, router])

	const handleCreated = useCallback(
		(instance: InstanceConfig) => {
			useInstanceRuntimeStore.getState().setSelectedInstanceId(instance.id)
			toast.success(t("instances.create.successToast"), {
				description: instance.name,
				action: {
					label: t("play.contextMenu.manage"),
					onClick: () => {
						void navigate({
							to: "/instances/$instanceId/mods",
							params: { instanceId: instance.id },
						})
					},
				},
			})
			void navigate({ to: "/" })
		},
		[navigate, t],
	)

	const handleImported = useCallback(
		(report: ImportReport) => {
			useInstanceRuntimeStore.getState().setSelectedInstanceId(report.instanceId)
			toast.success(t("instances.import.successToast"), {
				description: report.name,
				action: {
					label: t("play.contextMenu.manage"),
					onClick: () => {
						void navigate({
							to: "/instances/$instanceId/mods",
							params: { instanceId: report.instanceId },
						})
					},
				},
			})
			void navigate({ to: "/" })
		},
		[navigate, t],
	)

	return (
		<div className="@container mx-auto flex w-full max-w-4xl flex-col gap-4 @md:gap-5">
			<div className="flex items-start gap-3">
				<Button
					type="button"
					variant="outline"
					size="icon"
					aria-label={t("instances.newPage.back")}
					onClick={handleBack}
					className="mt-0.5 size-9 shrink-0 rounded-xl md:size-8"
				>
					<ArrowLeft className="size-4" />
				</Button>
				<div className="min-w-0 flex-1">
					<h1 className="text-lg font-semibold tracking-tight text-foreground">
						{t("instances.newPage.title")}
					</h1>
					<p className="text-xs text-muted-foreground">{t("instances.newPage.subtitle")}</p>
				</div>
			</div>

			{!isAndroid ? (
				<SegmentedControl
					layoutId="create-instance-tabs"
					options={tabOptions}
					value={activeTab}
					onChange={handleTabChange}
					size="md"
					fullWidth
				/>
			) : null}

			<section
				role="tabpanel"
				aria-label={
					activeTab === "create"
						? t("instances.newPage.tabs.create")
						: t("instances.newPage.tabs.import")
				}
				className="rounded-2xl border border-border bg-card p-4 @md:p-6"
			>
				<div className={cn(activeTab === "create" ? "block" : "hidden")}>
					<CreateInstanceFormPanel onCreated={handleCreated} />
				</div>
				{!isAndroid ? (
					<div className={cn(activeTab === "import" ? "block" : "hidden")}>
						<ImportInstancePanel onImported={handleImported} />
					</div>
				) : null}
			</section>
		</div>
	)
}

export default CreateInstancePage
