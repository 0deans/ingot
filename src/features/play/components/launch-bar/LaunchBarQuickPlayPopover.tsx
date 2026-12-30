import { ChevronUp, Globe, Play, Server } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useInstanceWorlds } from "@/features/play/api/instancesApi"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover"

interface LaunchBarQuickPlayPopoverProps {
	instanceId: string
	show: boolean
	onLaunch: (quickPlay: { server: string | null; world: string | null }) => void
}

const ACTION_TRANSITION: Transition = { duration: 0.18, ease: SMOOTH_EASE }

const LaunchBarQuickPlayPopover = ({
	instanceId,
	show,
	onLaunch,
}: LaunchBarQuickPlayPopoverProps) => {
	const { t } = useTranslation()

	const [open, setOpen] = useState(false)
	const [serverAddress, setServerAddress] = useState("")

	const worldsQuery = useInstanceWorlds(open ? instanceId : "")
	const worlds = worldsQuery.data ?? []

	const handleLaunchServer = () => {
		const trimmed = serverAddress.trim()
		if (!trimmed) {
			return
		}
		onLaunch({ server: trimmed, world: null })
		setOpen(false)
	}

	const handleLaunchWorld = (worldFolder: string) => {
		onLaunch({ server: null, world: worldFolder })
		setOpen(false)
	}

	return (
		<AnimatePresence initial={false}>
			{show ? (
				<motion.div
					key="quick-play-trigger"
					initial={{ opacity: 0, width: 0, overflow: "hidden" }}
					animate={{
						opacity: 1,
						width: "auto",
						transitionEnd: { overflow: "visible" },
					}}
					exit={{ opacity: 0, width: 0, overflow: "hidden" }}
					transition={ACTION_TRANSITION}
					className="shrink-0 rounded-r-xl"
				>
					<Popover open={open} onOpenChange={setOpen}>
						<PopoverTrigger
							render={
								<Button
									type="button"
									aria-label={t("play.quickPlay.label")}
									className="h-10 shrink-0 rounded-l-none rounded-r-xl border-l border-primary-foreground/20 px-2.5 shadow-lg shadow-primary/20 active:scale-95"
								>
									<ChevronUp className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
								</Button>
							}
						/>
						<PopoverContent
							side="top"
							align="end"
							sideOffset={10}
							className="w-92 max-w-[calc(100vw-1.5rem)] p-3"
						>
							<div className="space-y-2.5">
								<div className="flex flex-nowrap items-center gap-1.5">
									<div className="relative min-w-0 flex-1">
										<Server
											aria-hidden="true"
											className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
										/>
										<Input
											type="text"
											value={serverAddress}
											onChange={(e) => {
												setServerAddress(e.target.value)
											}}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault()
													handleLaunchServer()
												}
											}}
											placeholder={t("play.quickPlay.serverPlaceholder")}
											className="h-8 w-full rounded-lg border-border bg-background/80 pr-2.5 pl-7 text-[11.5px] md:text-[11.5px]"
										/>
									</div>
									<Button
										type="button"
										size="xs"
										disabled={!serverAddress.trim()}
										onClick={handleLaunchServer}
										className="h-8 shrink-0 gap-1 rounded-lg px-2.5 text-[11px] font-semibold whitespace-nowrap"
									>
										<Play className="size-2.5 fill-current" />
										<span>{t("common.join")}</span>
									</Button>
								</div>

								{worlds.length > 0 ? (
									<div className="space-y-1.5 border-t border-border pt-2">
										<p className="font-mono text-[9px] text-muted-foreground uppercase">
											{t("play.quickPlay.recentWorlds")}
										</p>
										<div className="flex flex-col gap-1">
											{worlds.slice(0, 3).map((world) => {
												return (
													<Button
														key={world.folderName}
														type="button"
														variant="outline"
														size="xs"
														title={world.displayName}
														onClick={() => {
															handleLaunchWorld(world.folderName)
														}}
														className="h-7 w-full max-w-full justify-start gap-1.5 rounded-lg border-border bg-background/70 px-2.5 text-[11px] text-foreground hover:border-primary/40 hover:bg-primary/10"
													>
														<Globe className="size-3 shrink-0 text-primary" />
														<span className="min-w-0 truncate">{world.displayName}</span>
													</Button>
												)
											})}
										</div>
									</div>
								) : null}
							</div>
						</PopoverContent>
					</Popover>
				</motion.div>
			) : null}
		</AnimatePresence>
	)
}

export default LaunchBarQuickPlayPopover
