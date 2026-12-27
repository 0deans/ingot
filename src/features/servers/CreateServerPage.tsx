import { getRouteApi, useNavigate } from "@tanstack/react-router"
import { ArrowLeft } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { useServers } from "@/features/servers/api/serversApi"
import ServerCreationForm from "@/features/servers/components/ServerCreationForm"
import ServerImportForm from "@/features/servers/components/ServerImportForm"
import { getApiErrorMessage } from "@/shared/api/apiError"
import SegmentedControl, { type SegmentedOption } from "@/shared/components/motion/SegmentedControl"
import { Button } from "@/shared/ui/button"

const creationRoute = getRouteApi("/servers/new")
type ServerCreationTab = "create" | "import"

const CreateServerPage = () => {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const filters = creationRoute.useSearch()
	const registry = useServers()

	const [tab, setTab] = useState<ServerCreationTab>("create")
	const tabs: SegmentedOption<ServerCreationTab>[] = [
		{ value: "create", label: t("servers.create.tabs.create") },
		{ value: "import", label: t("servers.create.tabs.import") },
	]

	const cancel = () => {
		void navigate({ to: "/servers", search: filters, replace: true })
	}

	const openCreatedServer = (server: ServerConfig) => {
		void navigate({ to: "/servers", search: { ...filters, server: server.id }, replace: true })
	}

	return (
		<div className="@container mx-auto flex w-full max-w-4xl flex-col gap-4 pb-6 @md:gap-5">
			<header className="flex items-start gap-3">
				<Button
					type="button"
					variant="outline"
					size="icon"
					aria-label={t("servers.backToList")}
					onClick={cancel}
					className="mt-0.5 size-8 shrink-0 rounded-xl pointer-coarse:size-11"
				>
					<ArrowLeft aria-hidden="true" />
				</Button>
				<div className="min-w-0 flex-1">
					<h1 className="text-lg font-semibold tracking-tight text-foreground">
						{t("servers.creatorModal.title")}
					</h1>
					<p className="text-xs text-muted-foreground">{t("servers.creatorModal.description")}</p>
				</div>
			</header>
			<SegmentedControl
				layoutId="create-server-tabs"
				options={tabs}
				value={tab}
				onChange={setTab}
				size="md"
				fullWidth
			/>
			<section
				role="tabpanel"
				aria-label={
					tab === "create" ? t("servers.create.tabs.create") : t("servers.create.tabs.import")
				}
				className="rounded-2xl border border-border bg-card p-4 @md:p-6"
			>
				<div
					hidden={tab !== "create"}
					className="motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in-0"
				>
					{registry.isError && !registry.data ? (
						<section className="flex flex-col items-start gap-3 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-center">
							<p role="alert" className="min-w-0 flex-1 text-sm wrap-anywhere">
								{getApiErrorMessage(registry.error, t("servers.loadFailed"))}
							</p>
							<div className="flex shrink-0 flex-wrap items-center gap-2">
								<Button variant="outline" onClick={cancel}>
									{t("common.cancel")}
								</Button>
								<Button
									onClick={() => {
										void registry.refetch()
									}}
								>
									{t("common.retry")}
								</Button>
							</div>
						</section>
					) : registry.data ? (
						<ServerCreationForm
							servers={registry.data}
							onCancel={cancel}
							onCreateServer={openCreatedServer}
						/>
					) : (
						<p role="status" className="text-sm text-muted-foreground">
							{t("common.loading")}
						</p>
					)}
				</div>
				<div
					hidden={tab !== "import"}
					className="motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in-0"
				>
					<ServerImportForm
						onImported={openCreatedServer}
						onCancel={() => {
							setTab("create")
						}}
					/>
				</div>
			</section>
		</div>
	)
}

export default CreateServerPage
