import { Download, FolderOpen, MoreVertical, Play, RefreshCw } from "lucide-react"
import { useTranslation } from "react-i18next"
import {
	useBedrockClientStatus,
	useInstallBedrockClient,
	useLaunchBedrockClient,
	useOpenBedrockFolder,
} from "@/features/play/api/bedrockApi"
import PlayCard from "@/features/play/components/PlayCard"
import { getColorTagDefinition } from "@/features/play/instanceModel"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"

interface BedrockCardProps {
	isSelected: boolean
	onSelect: (id: string) => void
	className?: string
}

const BEDROCK_INSTANCE_ID = "bedrock"
const BEDROCK_BADGE_CLASS = "border-cyan-500/30 bg-cyan-500/15 text-cyan-700 dark:text-cyan-300"

const BedrockCard = ({ isSelected, onSelect, className }: BedrockCardProps) => {
	const { t } = useTranslation()
	const statusQuery = useBedrockClientStatus()
	const installMutation = useInstallBedrockClient()
	const launchMutation = useLaunchBedrockClient()
	const openFolderMutation = useOpenBedrockFolder()

	const status = statusQuery.data

	if (isAndroidApp() || (status && status.platform !== "windows")) {
		return null
	}

	const isInstalled = status?.isInstalled ?? false
	const version = status?.version
	const edition = status?.edition
	const isRefreshing = statusQuery.isFetching

	const editionLabel =
		edition === "preview" ? t("bedrock.editionPreviewShort") : t("bedrock.editionRetailShort")

	const editionFullLabel =
		edition === "preview" ? t("bedrock.editionPreview") : t("bedrock.editionRetail")

	const tagStyle = getColorTagDefinition("cyan")

	const handleSelect = () => {
		onSelect(BEDROCK_INSTANCE_ID)
	}

	const handleRefresh = () => {
		void statusQuery.refetch()
	}

	const handleLaunch = () => {
		launchMutation.mutate()
	}

	const handleInstall = () => {
		installMutation.mutate()
	}

	const handleOpenFolder = (kind: string) => {
		openFolderMutation.mutate(kind)
	}

	let subtitle = t("bedrock.notInstalled")
	if (isInstalled) {
		subtitle = version
			? t("play.bedrock.subtitleWithVersion", {
					edition: editionLabel,
					version: t("common.versionPrefixed", { version }),
				})
			: editionLabel
	}
	const footerLeft = isInstalled ? t("bedrock.readyToPlay") : t("bedrock.installFromStore")
	const footerRight = isInstalled ? editionFullLabel : t("bedrock.msStoreEdition")

	return (
		<PlayCard
			isSelected={isSelected}
			ariaLabel={t("bedrock.selectAria")}
			borderHoverClass={tagStyle.borderHoverClass}
			activeRingClass={tagStyle.activeRingClass}
			className={className}
			onSelect={handleSelect}
		>
			<PlayCard.Header>
				<PlayCard.Identity>
					<img src="/loaders/bedrock.svg" alt="" className="size-4.5 shrink-0" />
					<PlayCard.Title>{t("bedrock.title")}</PlayCard.Title>
				</PlayCard.Identity>
				<PlayCard.Actions>
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={t("bedrock.actionsAria")}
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
							className="w-max max-w-[calc(100vw-2rem)] min-w-48"
							onClick={(e) => {
								e.stopPropagation()
							}}
						>
							{isInstalled ? (
								<DropdownMenuItem disabled={launchMutation.isPending} onClick={handleLaunch}>
									<Play className="size-3.5 fill-current text-primary" />
									<span>{t("common.launch")}</span>
								</DropdownMenuItem>
							) : (
								<DropdownMenuItem disabled={installMutation.isPending} onClick={handleInstall}>
									<Download className="size-3.5" />
									<span>{t("bedrock.installFromStore")}</span>
								</DropdownMenuItem>
							)}

							{isInstalled ? (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										onClick={() => {
											handleOpenFolder("worlds")
										}}
									>
										<FolderOpen className="size-3.5" />
										<span>{t("bedrock.openWorldsFolder")}</span>
									</DropdownMenuItem>
									<DropdownMenuItem
										onClick={() => {
											handleOpenFolder("resource_packs")
										}}
									>
										<FolderOpen className="size-3.5" />
										<span>{t("bedrock.openResourcePacks")}</span>
									</DropdownMenuItem>
								</>
							) : null}

							<DropdownMenuSeparator />
							<DropdownMenuItem disabled={isRefreshing} onClick={handleRefresh}>
								<RefreshCw className={cn("size-3.5", isRefreshing && "animate-spin")} />
								<span>{t("bedrock.refreshStatus")}</span>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</PlayCard.Actions>
			</PlayCard.Header>

			<PlayCard.Meta>
				<PlayCard.Badge className={BEDROCK_BADGE_CLASS}>{t("bedrock.engineLabel")}</PlayCard.Badge>
				<PlayCard.Subtitle>{subtitle}</PlayCard.Subtitle>
			</PlayCard.Meta>

			<PlayCard.Footer className="justify-between gap-2 font-mono text-[10px] leading-none text-muted-foreground">
				<span title={footerLeft} className="min-w-0 truncate">
					{footerLeft}
				</span>
				<span title={footerRight} className="max-w-[55%] min-w-0 truncate text-right">
					{footerRight}
				</span>
			</PlayCard.Footer>
		</PlayCard>
	)
}

export default BedrockCard
