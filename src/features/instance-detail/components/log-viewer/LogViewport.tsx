import { useVirtualizer } from "@tanstack/react-virtual"
import { AlertCircle, ArrowDownToLine, Loader2, Terminal } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useCallback, useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import { LEVEL_CLASS } from "@/features/instance-detail/components/log-viewer/logModel"
import { useLogViewer } from "@/features/instance-detail/components/log-viewer/LogViewerContext"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"

const JUMP_BUTTON_TRANSITION: Transition = {
	type: "spring",
	stiffness: 460,
	damping: 32,
	mass: 0.7,
}

const LogViewport = () => {
	const { t } = useTranslation()
	const { source, viewport } = useLogViewer()

	const scrollParentRef = useRef<HTMLDivElement>(null)
	const scrollRafRef = useRef<number | null>(null)
	const isAutoScrollingRef = useRef(false)
	const prevWrapLinesRef = useRef<boolean | null>(null)

	const { filteredLines, mode: sourceMode, activeFileName, activeKind } = source
	const { autoScroll, setAutoScroll, wrapLines, isExpanded } = viewport

	const lastFilteredLine = filteredLines[filteredLines.length - 1]
	const lastFilteredKey = lastFilteredLine
		? `${String(lastFilteredLine.key)}:${filteredLines.length}`
		: ""

	const rowVirtualizer = useVirtualizer({
		count: filteredLines.length,
		getScrollElement: () => {
			return scrollParentRef.current
		},
		getItemKey: (index) => {
			return `${sourceMode}:${String(filteredLines[index]?.key ?? index)}`
		},
		estimateSize: () => {
			return 20
		},
		overscan: 24,
	})

	const handleScroll = useCallback(() => {
		if (sourceMode !== "live" || isAutoScrollingRef.current) {
			return
		}
		const el = scrollParentRef.current
		if (!el) {
			return
		}
		const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
		if (distanceFromBottom > 48 && autoScroll) {
			setAutoScroll(false)
		} else if (distanceFromBottom <= 16 && !autoScroll) {
			setAutoScroll(true)
		}
	}, [autoScroll, setAutoScroll, sourceMode])

	const handleJumpToLatest = useCallback(() => {
		setAutoScroll(true)
		const el = scrollParentRef.current
		if (el) {
			isAutoScrollingRef.current = true
			el.scrollTop = el.scrollHeight
			requestAnimationFrame(() => {
				isAutoScrollingRef.current = false
			})
		}
	}, [setAutoScroll])

	useEffect(() => {
		if (sourceMode === "files" && scrollParentRef.current) {
			scrollParentRef.current.scrollTop = 0
		}
	}, [activeFileName, activeKind, sourceMode])

	useEffect(() => {
		if (prevWrapLinesRef.current === null) {
			prevWrapLinesRef.current = wrapLines
			return
		}
		if (prevWrapLinesRef.current === wrapLines) {
			return
		}
		prevWrapLinesRef.current = wrapLines
		rowVirtualizer.measure()
	}, [rowVirtualizer, wrapLines])

	useEffect(() => {
		if (!autoScroll || sourceMode !== "live" || filteredLines.length === 0) {
			return
		}
		if (scrollRafRef.current !== null) {
			return
		}
		scrollRafRef.current = requestAnimationFrame(() => {
			scrollRafRef.current = null
			const container = scrollParentRef.current
			if (container) {
				isAutoScrollingRef.current = true
				container.scrollTop = container.scrollHeight
				requestAnimationFrame(() => {
					isAutoScrollingRef.current = false
				})
			}
		})
	}, [autoScroll, filteredLines.length, lastFilteredKey, sourceMode])

	useEffect(() => {
		return () => {
			if (scrollRafRef.current !== null) {
				cancelAnimationFrame(scrollRafRef.current)
			}
		}
	}, [])

	if (source.isLoading) {
		return (
			<div className="relative overflow-hidden rounded-2xl border border-border bg-card">
				<div className="flex h-64 items-center justify-center gap-2 p-8 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					<span>
						{sourceMode === "live"
							? t("instanceDetail.logs.loadingLive")
							: t("instanceDetail.logs.loadingFile")}
					</span>
				</div>
			</div>
		)
	}

	if (source.error) {
		const errorMessage =
			source.error instanceof Error
				? source.error.message
				: t("instanceDetail.logs.loadError")
		return (
			<div className="relative overflow-hidden rounded-2xl border border-border bg-card">
				<div className="flex h-64 flex-col items-center justify-center gap-2 p-8 text-center">
					<AlertCircle className="size-7 text-destructive" />
					<p className="text-xs font-medium text-destructive">{errorMessage}</p>
				</div>
			</div>
		)
	}

	if (filteredLines.length === 0) {
		const emptyTitle =
			source.totalSourceLines === 0 && sourceMode === "live"
				? t("instanceDetail.logs.noOutputYet")
				: t("instanceDetail.logs.noMatchingLines")

		let emptyDescription: string = t(
			"instanceDetail.logs.emptyFilesDescription")
		if (source.totalSourceLines > 0) {
			emptyDescription = t(
				"instanceDetail.logs.emptyFilteredDescription")
		} else if (sourceMode === "live") {
			emptyDescription = t(
				"instanceDetail.logs.emptyLiveDescription")
		}

		return (
			<div className="relative overflow-hidden rounded-2xl border border-border bg-card">
				<div className="flex h-64 flex-col items-center justify-center gap-2 p-10 text-center">
					<Terminal className="size-8 text-muted-foreground/60" />
					<p className="text-sm font-medium text-foreground">{emptyTitle}</p>
					<p className="text-xs text-muted-foreground">{emptyDescription}</p>
				</div>
			</div>
		)
	}

	const virtualItems = rowVirtualizer.getVirtualItems()
	const showJumpToLatest = sourceMode === "live" && !autoScroll

	return (
		<div className="relative overflow-hidden rounded-2xl border border-border bg-card">
			<div
				ref={scrollParentRef}
				onScroll={handleScroll}
				className={cn(
					"custom-scrollbar overflow-y-auto bg-background/60 p-3.5 font-mono text-[11.5px] leading-relaxed select-text",
					wrapLines ? "overflow-x-hidden" : "overflow-x-auto",
					isExpanded
						? "h-[clamp(22rem,calc(100dvh-15rem),58rem)]"
						: "h-[clamp(15rem,46dvh,28rem)] md:h-[clamp(18rem,calc(100dvh-22rem),46rem)]",
				)}
			>
				<div
					style={{
						height: `${rowVirtualizer.getTotalSize()}px`,
						width: wrapLines ? "100%" : "max-content",
						minWidth: "100%",
						position: "relative",
					}}
				>
					{virtualItems.map((virtualRow) => {
						const line = filteredLines[virtualRow.index]
						if (!line) {
							return null
						}
						return (
							<div
								key={virtualRow.key}
								data-index={virtualRow.index}
								ref={rowVirtualizer.measureElement}
								style={{
									position: "absolute",
									top: 0,
									left: 0,
									width: wrapLines ? "100%" : "auto",
									transform: `translateY(${virtualRow.start}px)`,
								}}
								className={cn(
									LEVEL_CLASS[line.level],
									wrapLines ? "wrap-break-word whitespace-pre-wrap" : "whitespace-pre",
								)}
							>
								{line.raw.length > 0 ? line.raw : "\u00A0"}
							</div>
						)
					})}
				</div>
			</div>

			<AnimatePresence initial={false}>
				{showJumpToLatest ? (
					<motion.div
						key="jump-to-latest"
						initial={{ opacity: 0, y: 12, scale: 0.94 }}
						animate={{ opacity: 1, y: 0, scale: 1 }}
						exit={{ opacity: 0, y: 8, scale: 0.95 }}
						transition={JUMP_BUTTON_TRANSITION}
						className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center"
					>
						<Button
							type="button"
							size="xs"
							onClick={handleJumpToLatest}
							className="pointer-events-auto h-7 rounded-full px-3 text-[11px] font-semibold shadow-lg ring-1 ring-white/15"
						>
							<ArrowDownToLine className="size-3" />
							<span>{t("instanceDetail.logs.jumpToLatest")}</span>
						</Button>
					</motion.div>
				) : null}
			</AnimatePresence>
		</div>
	)
}

export default LogViewport
