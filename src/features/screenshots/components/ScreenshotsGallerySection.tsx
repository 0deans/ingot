import { useNavigate, useSearch } from "@tanstack/react-router"
import { AlertCircle, Camera, Loader2, RefreshCw } from "lucide-react"
import { useCallback, useDeferredValue, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { ScreenshotInfo } from "@/bindings"
import {
	useAllScreenshots,
	useRevealScreenshotFile,
} from "@/features/screenshots/api/screenshotsApi"
import DeleteScreenshotDialog from "@/features/screenshots/components/DeleteScreenshotDialog"
import LightboxModal from "@/features/screenshots/components/LightboxModal"
import ScreenshotCard from "@/features/screenshots/components/ScreenshotCard"
import { useCopyScreenshotImage } from "@/features/screenshots/hooks/useCopyScreenshotImage"
import {
	filterScreenshots,
	sortScreenshots,
	type ScreenshotSortOption,
} from "@/features/screenshots/screenshotsModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

const GALLERY_PAGE_SIZE = 36

const ScreenshotsGallerySection = () => {
	const { t } = useTranslation()
	const navigate = useNavigate({ from: "/screenshots" })
	const search = useSearch({ from: "/screenshots" })
	const { data: screenshots, isLoading, isError, error, refetch } = useAllScreenshots()
	const revealMutation = useRevealScreenshotFile()
	const copyMutation = useCopyScreenshotImage()

	const searchQuery = search.q ?? ""
	const instanceId = search.instance ?? null
	const sort: ScreenshotSortOption = search.sort ?? "date-desc"
	const lightboxId = search.lightbox ?? null

	const deferredQuery = useDeferredValue(searchQuery)
	const paginationKey = `${instanceId ?? "all"}:${deferredQuery}:${sort}`

	const [visibleLimit, setVisibleLimit] = useState<{ key: string; count: number }>({
		key: paginationKey,
		count: GALLERY_PAGE_SIZE,
	})
	const [deleteTarget, setDeleteTarget] = useState<ScreenshotInfo | null>(null)

	const currentLimit = visibleLimit.key === paginationKey ? visibleLimit.count : GALLERY_PAGE_SIZE

	const filteredScreenshots = useMemo(() => {
		const list = screenshots ?? []
		const filtered = filterScreenshots(list, {
			instanceId,
			query: deferredQuery,
		})
		return sortScreenshots(filtered, sort)
	}, [deferredQuery, instanceId, screenshots, sort])

	const visibleScreenshots = useMemo(() => {
		return filteredScreenshots.slice(0, currentLimit)
	}, [currentLimit, filteredScreenshots])

	const activeLightboxIndex = useMemo(() => {
		if (!lightboxId) {
			return -1
		}
		return filteredScreenshots.findIndex((shot) => {
			return shot.id === lightboxId
		})
	}, [filteredScreenshots, lightboxId])

	let activeLightboxShot: ScreenshotInfo | null = null
	if (activeLightboxIndex >= 0) {
		activeLightboxShot = filteredScreenshots[activeLightboxIndex] ?? null
	}

	const setLightboxId = useCallback(
		(nextId: string | undefined, replace: boolean) => {
			void navigate({
				search: (prev) => {
					return { ...prev, lightbox: nextId }
				},
				replace,
			})
		},
		[navigate],
	)

	const stepLightbox = useCallback(
		(delta: -1 | 1) => {
			const total = filteredScreenshots.length
			if (total <= 1 || activeLightboxIndex < 0) {
				return
			}
			const nextIndex = (activeLightboxIndex + delta + total) % total
			const target = filteredScreenshots[nextIndex]
			if (!target) {
				return
			}
			setLightboxId(target.id, true)
		},
		[activeLightboxIndex, filteredScreenshots, setLightboxId],
	)

	const handleOpenLightbox = useCallback(
		(shot: ScreenshotInfo) => {
			setLightboxId(shot.id, false)
		},
		[setLightboxId],
	)

	const handleCloseLightbox = useCallback(() => {
		setLightboxId(undefined, true)
	}, [setLightboxId])

	const handlePreviousLightbox = useCallback(() => {
		stepLightbox(-1)
	}, [stepLightbox])

	const handleNextLightbox = useCallback(() => {
		stepLightbox(1)
	}, [stepLightbox])

	const handleRequestDelete = useCallback((shot: ScreenshotInfo) => {
		setDeleteTarget(shot)
	}, [])

	const handleRevealFile = useCallback(
		(filePath: string) => {
			revealMutation.mutate(filePath, {
				onError: (err) => {
					toast.error(t("screenshots.actions.revealError"), {
						description: getApiErrorMessage(err, t("screenshots.actions.revealError")),
					})
				},
			})
		},
		[revealMutation, t],
	)

	const handleCopyImage = useCallback(
		(filePath: string) => {
			copyMutation.mutate(filePath)
		},
		[copyMutation],
	)

	const copyingFilePath = copyMutation.isPending ? (copyMutation.variables ?? null) : null

	const handleDeleted = useCallback(
		(deletedId: string) => {
			if (lightboxId === deletedId) {
				handleCloseLightbox()
			}
		},
		[handleCloseLightbox, lightboxId],
	)

	const handleShowMore = useCallback(() => {
		setVisibleLimit((prev) => {
			const current = prev.key === paginationKey ? prev.count : GALLERY_PAGE_SIZE
			return {
				key: paginationKey,
				count: current + GALLERY_PAGE_SIZE,
			}
		})
	}, [paginationKey])

	const handleRetry = useCallback(() => {
		void refetch()
	}, [refetch])

	const hasActiveFilters = searchQuery.trim().length > 0 || instanceId !== null

	if (isLoading && !screenshots) {
		return (
			<ContentStateTransition stateKey="screenshots-loading">
				<div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card/65 p-12 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin text-primary" />
					<span>{t("screenshots.loading")}</span>
				</div>
			</ContentStateTransition>
		)
	}

	if (isError && !screenshots) {
		return (
			<ContentStateTransition stateKey="screenshots-error">
				<div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-destructive/12 text-destructive">
						<AlertCircle className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{t("screenshots.loadError")}</p>
						<p className="max-w-md text-xs text-muted-foreground">
							{getApiErrorMessage(error, t("screenshots.loadErrorDescription"))}
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={handleRetry}
						className="cursor-pointer rounded-xl px-3.5 text-xs"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("screenshots.retry")}</span>
					</Button>
				</div>
			</ContentStateTransition>
		)
	}

	if (filteredScreenshots.length === 0) {
		return (
			<ContentStateTransition stateKey="screenshots-empty">
				<div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-border bg-card/45 px-6 py-12 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
						<Camera className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-sm font-semibold text-foreground">{t("screenshots.emptyTitle")}</p>
						<p className="max-w-md text-xs text-balance text-muted-foreground">
							{hasActiveFilters
								? t("screenshots.emptyFilteredDescription")
								: t("screenshots.emptyDescription")}
						</p>
					</div>
				</div>
			</ContentStateTransition>
		)
	}

	return (
		<>
			<ContentStateTransition stateKey="screenshots-list">
				<div className="flex flex-col gap-4">
					<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,290px),1fr))] gap-4">
						{visibleScreenshots.map((shot) => {
							return (
								<ScreenshotCard
									key={shot.id}
									screenshot={shot}
									isCopying={copyingFilePath === shot.filePath}
									onOpenLightbox={handleOpenLightbox}
									onCopyImage={handleCopyImage}
									onRevealFile={handleRevealFile}
									onRequestDelete={handleRequestDelete}
								/>
							)
						})}
					</div>

					{filteredScreenshots.length > visibleScreenshots.length ? (
						<div className="flex justify-center pt-1">
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={handleShowMore}
								className="cursor-pointer rounded-xl px-4 text-xs"
							>
								{t("screenshots.actions.showMore", {
									count: filteredScreenshots.length - visibleScreenshots.length,
								})}
							</Button>
						</div>
					) : null}
				</div>
			</ContentStateTransition>

			<LightboxModal
				screenshot={activeLightboxShot}
				currentIndex={activeLightboxIndex}
				totalCount={filteredScreenshots.length}
				disabledKeyboard={deleteTarget !== null}
				onClose={handleCloseLightbox}
				onPrevious={handlePreviousLightbox}
				onNext={handleNextLightbox}
				onRequestDelete={handleRequestDelete}
			/>

			<DeleteScreenshotDialog
				screenshot={deleteTarget}
				onOpenChange={(open) => {
					if (!open) {
						setDeleteTarget(null)
					}
				}}
				onDeleted={handleDeleted}
			/>
		</>
	)
}

export default ScreenshotsGallerySection
