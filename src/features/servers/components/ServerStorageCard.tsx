import { ChevronDown, Globe, HardDrive } from "lucide-react"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { useServerStorage } from "@/features/servers/api/serversApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatBytes, formatPercent } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

interface ServerStorageCardProps {
	serverId: string
}

const colors: Readonly<Record<string, string>> = {
	server: "bg-primary",
	worlds: "bg-sky-500",
	plugins: "bg-violet-500",
	backups: "bg-amber-500",
	logs: "bg-pink-500",
}

const STORAGE_CATEGORY_KEYS: Readonly<
	Record<
		string,
		| "servers.storage.server"
		| "servers.storage.worlds"
		| "servers.storage.plugins"
		| "servers.storage.backups"
		| "servers.storage.logs"
		| "servers.storage.other"
	>
> = {
	server: "servers.storage.server",
	worlds: "servers.storage.worlds",
	plugins: "servers.storage.plugins",
	backups: "servers.storage.backups",
	logs: "servers.storage.logs",
	other: "servers.storage.other",
}

const ServerStorageCard = ({ serverId }: ServerStorageCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const storage = useServerStorage(serverId)
	const worldDetailsId = useId()

	const [selection, setSelection] = useState<{ serverId: string; categoryId: string }>()

	const data = storage.data
	const total = data?.totalBytes ?? 0
	const categories =
		data?.categories.filter(({ bytes }) => {
			return bytes > 0
		}) ?? []
	const selectedId =
		selection?.serverId === serverId &&
		categories.some(({ id }) => {
			return id === selection.categoryId
		})
			? selection.categoryId
			: undefined
	const worlds = data?.worlds ?? []
	const showWorlds = selectedId === "worlds" && worlds.length > 0

	return (
		<section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4">
			<header className="flex flex-wrap items-center gap-2">
				<h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold wrap-anywhere">
					<HardDrive aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					{t("servers.overview.storage")}
				</h2>
				{data && (
					<span className="ml-auto shrink-0 text-sm font-semibold whitespace-nowrap tabular-nums">
						{formatBytes(total, locale, t)}
					</span>
				)}
			</header>
			{storage.isPending && (
				<p role="status" className="text-xs">
					{t("common.loading")}
				</p>
			)}
			{storage.isError && (
				<div className="flex flex-wrap items-center gap-2">
					<p role="alert" className="text-xs text-destructive">
						{getApiErrorMessage(storage.error, t("servers.overview.storageFailed"))}
					</p>
					<Button
						size="sm"
						variant="outline"
						onClick={() => {
							void storage.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{data && (
				<>
					{categories.length > 0 ? (
						<>
							<div
								aria-hidden="true"
								className="flex h-2.5 gap-px overflow-hidden rounded-full bg-muted"
							>
								{categories.map((category) => {
									return (
										<span
											key={category.id}
											className={cn(
												"min-w-1 basis-0 motion-safe:transition-opacity",
												colors[category.id] ?? "bg-muted-foreground",
												selectedId && selectedId !== category.id && "opacity-30",
											)}
											style={{ flexGrow: category.bytes }}
										/>
									)
								})}
							</div>
							<div>
								<ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
									{categories.map((category) => {
										const share = total > 0 ? category.bytes / total : 0
										const shareLabel =
											share > 0 && share < 0.001
												? t("servers.storage.lessThan", {
														percent: formatPercent(0.001, locale, { maximumFractionDigits: 1 }),
													})
												: formatPercent(share, locale, { maximumFractionDigits: 1 })
										const selected = selectedId === category.id
										const categoryLabel = t(
											STORAGE_CATEGORY_KEYS[category.id] ?? "servers.storage.other",
										)
										return (
											<li key={category.id} className="min-w-0">
												<button
													type="button"
													aria-pressed={selected}
													aria-expanded={
														category.id === "worlds" && worlds.length > 0 ? showWorlds : undefined
													}
													aria-controls={
														category.id === "worlds" && showWorlds ? worldDetailsId : undefined
													}
													onClick={() => {
														setSelection(
															selected ? undefined : { serverId, categoryId: category.id },
														)
													}}
													className="flex h-full min-h-11 w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border border-border bg-background/60 px-3 py-2 text-left text-xs hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-ring aria-pressed:bg-muted motion-safe:transition-[background-color,border-color,scale] motion-safe:duration-200 motion-safe:active:scale-[0.98]"
												>
													<span className="flex min-w-0 items-center gap-2">
														<span
															aria-hidden="true"
															className={cn(
																"size-2 shrink-0 rounded-full",
																colors[category.id] ?? "bg-muted-foreground",
															)}
														/>
														<span
															title={categoryLabel}
															className="min-w-0 truncate text-muted-foreground"
														>
															{categoryLabel}
														</span>
														{category.id === "worlds" && worlds.length > 0 && (
															<ChevronDown
																aria-hidden="true"
																className={cn(
																	"ml-auto size-3 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200",
																	selected && "rotate-180",
																)}
															/>
														)}
													</span>
													<span className="flex w-full flex-wrap items-baseline justify-between gap-x-2 tabular-nums">
														<strong className="font-semibold">
															{formatBytes(category.bytes, locale, t)}
														</strong>
														<span className="text-muted-foreground">{shareLabel}</span>
													</span>
												</button>
											</li>
										)
									})}
								</ul>
								<AnimatedCollapse show={showWorlds} innerClassName="pt-3">
									<div id={worldDetailsId} className="border-l-2 border-sky-500/40 pl-3">
										<h3 className="text-xs font-semibold">{t("servers.storage.worldBreakdown")}</h3>
										<ul className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-2 text-xs">
											{worlds.map((world) => {
												return (
													<li
														key={world.name}
														className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-border bg-background/60 px-2.5 py-2"
													>
														<Globe aria-hidden="true" className="size-3.5 shrink-0 text-sky-500" />
														<span title={world.name} className="min-w-0 truncate">
															{world.name}
														</span>
														<span className="font-medium tabular-nums">
															{formatBytes(world.bytes, locale, t)}
														</span>
													</li>
												)
											})}
										</ul>
									</div>
								</AnimatedCollapse>
							</div>
						</>
					) : (
						<p className="text-xs text-muted-foreground">{t("servers.storage.empty")}</p>
					)}
					{data.deviceFreeBytes != null && (
						<p className="border-t border-border pt-2 text-xs text-muted-foreground tabular-nums">
							{data.deviceTotalBytes != null
								? t("servers.storage.deviceCapacity", {
										free: formatBytes(data.deviceFreeBytes, locale, t),
										total: formatBytes(data.deviceTotalBytes, locale, t),
									})
								: t("servers.storage.deviceFree", {
										size: formatBytes(data.deviceFreeBytes, locale, t),
									})}
						</p>
					)}
				</>
			)}
		</section>
	)
}

export default ServerStorageCard
