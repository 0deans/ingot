import {
	createContext,
	type ReactNode,
	startTransition,
	useCallback,
	useContext,
	useDeferredValue,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react"
import { useTranslation } from "react-i18next"
import type { ContentCategory, ContentUpdateCandidate } from "@/bindings"
import {
	useCheckContentUpdates,
	useInstanceContent,
} from "@/features/instance-detail/api/instanceContentApi"
import type { PreparedContentItem } from "@/features/instance-detail/components/content/ContentItemRow"
import {
	filterContentItems,
	prepareContentItems,
	type StateFilter,
	toggleStringInSet,
} from "@/features/instance-detail/components/content/contentModel"
import { useInstanceById } from "@/features/play/hooks/useInstanceRuntime"
import { supportsMods } from "@/features/play/instanceModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { toast } from "@/shared/ui/sonner"

export interface InstanceContentScope {
	instanceId: string
	category: ContentCategory
	canHaveMods: boolean
	setCategory: (nextCategory: ContentCategory) => void
}

export interface InstanceContentListState {
	totalItemCount: number
	filteredItems: PreparedContentItem[]
	isLoading: boolean
	isPlaceholderData: boolean
	isError: boolean
	error: unknown
}

export interface InstanceContentFiltersState {
	searchQuery: string
	stateFilter: StateFilter
	setSearchQuery: (query: string) => void
	setStateFilter: (nextFilter: StateFilter) => void
	resetFilters: () => void
}

export interface InstanceContentSelectionState {
	selectedFiles: ReadonlySet<string>
	toggleSelect: (fileName: string) => void
	selectAllVisible: () => void
	clearSelection: () => void
	removeSelected: (fileName: string) => void
}

export interface InstanceContentUpdatesState {
	candidates: ContentUpdateCandidate[]
	updateByFileName: ReadonlyMap<string, ContentUpdateCandidate>
	isChecking: boolean
	isDialogOpen: boolean
	openOrCheck: () => void
	recheck: () => void
	setDialogOpen: (open: boolean) => void
	clearUpdates: () => void
}

export interface InstanceContentContextValue {
	scope: InstanceContentScope
	list: InstanceContentListState
	filters: InstanceContentFiltersState
	selection: InstanceContentSelectionState
	updates: InstanceContentUpdatesState
}

const InstanceContentContext = createContext<InstanceContentContextValue | null>(null)

interface InstanceContentProviderProps {
	instanceId: string
	children: ReactNode
}

export const InstanceContentProvider = ({ instanceId, children }: InstanceContentProviderProps) => {
	const { t } = useTranslation()
	const { instance } = useInstanceById(instanceId)
	const checkUpdatesMutation = useCheckContentUpdates()

	const checkRequestIdRef = useRef(0)

	const canHaveMods = instance ? supportsMods(instance.loader) : true

	const [category, setCategory] = useState<ContentCategory>(() => {
		return canHaveMods ? "mod" : "resourcePack"
	})
	const [searchQuery, setSearchQuery] = useState("")
	const [stateFilter, setStateFilter] = useState<StateFilter>("all")
	const [selectedFiles, setSelectedFiles] = useState<Set<string>>(() => {
		return new Set()
	})
	const [updateCandidates, setUpdateCandidates] = useState<ContentUpdateCandidate[]>([])
	const [showUpdatesDialog, setShowUpdatesDialog] = useState(false)
	const [checkingScope, setCheckingScope] = useState<{
		requestId: number
		category: ContentCategory
	} | null>(null)

	const deferredSearchQuery = useDeferredValue(searchQuery)
	const effectiveCategory: ContentCategory =
		!canHaveMods && category === "mod" ? "resourcePack" : category

	const {
		data: contentData,
		isLoading,
		isPlaceholderData,
		isError,
		error,
	} = useInstanceContent(instanceId, effectiveCategory)

	const updateByFileName = useMemo(() => {
		const map = new Map<string, ContentUpdateCandidate>()
		for (const candidate of updateCandidates) {
			map.set(candidate.fileName, candidate)
		}
		return map
	}, [updateCandidates])

	const preparedItems = useMemo(() => {
		return prepareContentItems(contentData?.items ?? [])
	}, [contentData?.items])

	const filteredItems = useMemo(() => {
		return filterContentItems(preparedItems, stateFilter, deferredSearchQuery)
	}, [deferredSearchQuery, preparedItems, stateFilter])

	const validSelectedFiles = useMemo<ReadonlySet<string>>(() => {
		if (selectedFiles.size === 0) {
			return selectedFiles
		}
		const existingItemNames = preparedItems.map((entry) => {
			return entry.item.fileName
		})
		const existingNameSet = new Set(existingItemNames)
		const remainingNames: string[] = []
		let removedAny = false
		for (const fileName of selectedFiles) {
			if (existingNameSet.has(fileName)) {
				remainingNames.push(fileName)
			} else {
				removedAny = true
			}
		}
		if (!removedAny) {
			return selectedFiles
		}
		return new Set(remainingNames)
	}, [preparedItems, selectedFiles])

	const handleCategoryChange = useCallback((nextCategory: ContentCategory) => {
		checkRequestIdRef.current += 1
		setCheckingScope(null)
		startTransition(() => {
			setCategory(nextCategory)
			setSelectedFiles(new Set())
			setUpdateCandidates([])
			setShowUpdatesDialog(false)
		})
	}, [])

	const handleStateFilterChange = useCallback((nextFilter: StateFilter) => {
		startTransition(() => {
			setStateFilter(nextFilter)
		})
	}, [])

	const handleResetFilters = useCallback(() => {
		startTransition(() => {
			setSearchQuery("")
			setStateFilter("all")
		})
	}, [])

	const handleToggleSelect = useCallback((fileName: string) => {
		setSelectedFiles((prev) => {
			return toggleStringInSet(prev, fileName)
		})
	}, [])

	const handleSelectAllVisible = useCallback(() => {
		const allFilteredNames = filteredItems.map((entry) => {
			return entry.item.fileName
		})
		setSelectedFiles(new Set(allFilteredNames))
	}, [filteredItems])

	const handleClearSelection = useCallback(() => {
		setSelectedFiles(new Set())
	}, [])

	const handleRemoveSelected = useCallback((fileName: string) => {
		setSelectedFiles((prev) => {
			if (!prev.has(fileName)) {
				return prev
			}
			const next = new Set(prev)
			next.delete(fileName)
			return next
		})
	}, [])

	const handleCheckUpdates = useCallback(async () => {
		if (isPlaceholderData) {
			return
		}
		const targetCategory = effectiveCategory
		const requestId = checkRequestIdRef.current + 1
		checkRequestIdRef.current = requestId
		setCheckingScope({ requestId, category: targetCategory })

		try {
			const result = await checkUpdatesMutation.mutateAsync({
				instanceId,
				category: targetCategory,
			})
			if (checkRequestIdRef.current !== requestId) {
				return
			}
			setUpdateCandidates(result.updates)
			setShowUpdatesDialog(result.updates.length > 0)
			if (result.updates.length === 0) {
				toast.info(t("instanceDetail.content.upToDate"))
			}
		} catch (err: unknown) {
			if (checkRequestIdRef.current !== requestId) {
				return
			}
			toast.error(t("instanceDetail.content.checkUpdatesError"), {
				description: getApiErrorMessage(err, t("instanceDetail.content.checkUpdatesError")),
			})
		} finally {
			setCheckingScope((prev) => {
				if (prev !== null && prev.requestId === requestId) {
					return null
				}
				return prev
			})
		}
	}, [checkUpdatesMutation, effectiveCategory, instanceId, isPlaceholderData, t])

	const handleOpenOrCheckUpdates = useCallback(() => {
		if (updateCandidates.length > 0) {
			setShowUpdatesDialog(true)
			return
		}
		void handleCheckUpdates()
	}, [handleCheckUpdates, updateCandidates.length])

	const handleRecheckUpdates = useCallback(() => {
		void handleCheckUpdates()
	}, [handleCheckUpdates])

	const handleClearUpdates = useCallback(() => {
		checkRequestIdRef.current += 1
		setCheckingScope(null)
		setUpdateCandidates([])
		setShowUpdatesDialog(false)
		setSelectedFiles(new Set())
	}, [])

	useEffect(() => {
		return () => {
			checkRequestIdRef.current += 1
		}
	}, [effectiveCategory, instanceId])

	const isCheckingUpdates = checkingScope !== null && checkingScope.category === effectiveCategory

	const scope = useMemo<InstanceContentScope>(() => {
		return {
			instanceId,
			category: effectiveCategory,
			canHaveMods,
			setCategory: handleCategoryChange,
		}
	}, [canHaveMods, effectiveCategory, handleCategoryChange, instanceId])

	const list = useMemo<InstanceContentListState>(() => {
		return {
			totalItemCount: preparedItems.length,
			filteredItems,
			isLoading,
			isPlaceholderData,
			isError,
			error,
		}
	}, [error, filteredItems, isError, isLoading, isPlaceholderData, preparedItems.length])

	const filters = useMemo<InstanceContentFiltersState>(() => {
		return {
			searchQuery,
			stateFilter,
			setSearchQuery,
			setStateFilter: handleStateFilterChange,
			resetFilters: handleResetFilters,
		}
	}, [handleResetFilters, handleStateFilterChange, searchQuery, stateFilter])

	const selection = useMemo<InstanceContentSelectionState>(() => {
		return {
			selectedFiles: validSelectedFiles,
			toggleSelect: handleToggleSelect,
			selectAllVisible: handleSelectAllVisible,
			clearSelection: handleClearSelection,
			removeSelected: handleRemoveSelected,
		}
	}, [
		handleClearSelection,
		handleRemoveSelected,
		handleSelectAllVisible,
		handleToggleSelect,
		validSelectedFiles,
	])

	const updates = useMemo<InstanceContentUpdatesState>(() => {
		return {
			candidates: updateCandidates,
			updateByFileName,
			isChecking: isCheckingUpdates,
			isDialogOpen: showUpdatesDialog,
			openOrCheck: handleOpenOrCheckUpdates,
			recheck: handleRecheckUpdates,
			setDialogOpen: setShowUpdatesDialog,
			clearUpdates: handleClearUpdates,
		}
	}, [
		handleClearUpdates,
		handleOpenOrCheckUpdates,
		handleRecheckUpdates,
		isCheckingUpdates,
		showUpdatesDialog,
		updateByFileName,
		updateCandidates,
	])

	const contextValue = useMemo<InstanceContentContextValue>(() => {
		return {
			scope,
			list,
			filters,
			selection,
			updates,
		}
	}, [filters, list, scope, selection, updates])

	return (
		<InstanceContentContext.Provider value={contextValue}>
			{children}
		</InstanceContentContext.Provider>
	)
}

export const useInstanceContentContext = (): InstanceContentContextValue => {
	const context = useContext(InstanceContentContext)
	if (context === null) {
		throw new Error("useInstanceContentContext must be used inside InstanceContentProvider")
	}
	return context
}
