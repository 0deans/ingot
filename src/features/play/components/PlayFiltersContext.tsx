import { getRouteApi } from "@tanstack/react-router"
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react"
import type { EngineFilter, GroupByOption, SortByOption, TagFilter } from "@/features/play/types"

const playRouteApi = getRouteApi("/")

export interface PlayFiltersState {
	query: string
	engine: EngineFilter
	tag: TagFilter
	groupBy: GroupByOption
	sortBy: SortByOption
	isFlatGrid: boolean
	hasQuery: boolean
	isEngineFiltered: boolean
	isTagFiltered: boolean
	activeFilterCount: number
	hasActiveFilters: boolean
}

export interface PlayFiltersActions {
	setQuery: (query: string) => void
	setEngine: (engine: EngineFilter) => void
	setTag: (tag: TagFilter) => void
	setGroupBy: (groupBy: GroupByOption) => void
	setSortBy: (sortBy: SortByOption) => void
	resetFilters: () => void
}

export interface PlayFiltersContextValue {
	state: PlayFiltersState
	actions: PlayFiltersActions
}

interface PlayFiltersProviderProps {
	children: ReactNode
}

const PlayFiltersContext = createContext<PlayFiltersContextValue | null>(null)

export const PlayFiltersProvider = ({ children }: PlayFiltersProviderProps) => {
	const search = playRouteApi.useSearch()
	const navigate = playRouteApi.useNavigate()

	const [sortBy, setSortBy] = useState<SortByOption>("lastPlayed")

	const setQuery = useCallback(
		(nextQuery: string) => {
			void navigate({
				search: (prev) => {
					return { ...prev, q: nextQuery }
				},
				replace: true,
			})
		},
		[navigate],
	)

	const setEngine = useCallback(
		(nextEngine: EngineFilter) => {
			void navigate({
				search: (prev) => {
					return { ...prev, engine: nextEngine }
				},
				replace: true,
			})
		},
		[navigate],
	)

	const setTag = useCallback(
		(nextTag: TagFilter) => {
			void navigate({
				search: (prev) => {
					return { ...prev, tag: nextTag }
				},
				replace: true,
			})
		},
		[navigate],
	)

	const setGroupBy = useCallback(
		(nextGroupBy: GroupByOption) => {
			void navigate({
				to: "/",
				search: (prev) => {
					return { ...prev, groupBy: nextGroupBy }
				},
				replace: true,
			})
		},
		[navigate],
	)

	const resetFilters = useCallback(() => {
		void navigate({
			search: (prev) => {
				return {
					...prev,
					q: "",
					engine: "all",
					tag: "all",
				}
			},
			replace: true,
		})
	}, [navigate])

	const state = useMemo<PlayFiltersState>(() => {
		const isEngineFiltered = search.engine !== "all"
		const isTagFiltered = search.tag !== "all"
		const hasQuery = search.q.trim().length > 0
		const activeFilterCount = (isEngineFiltered ? 1 : 0) + (isTagFiltered ? 1 : 0)

		return {
			query: search.q,
			engine: search.engine,
			tag: search.tag,
			groupBy: search.groupBy,
			sortBy,
			isFlatGrid: search.groupBy === "none",
			hasQuery,
			isEngineFiltered,
			isTagFiltered,
			activeFilterCount,
			hasActiveFilters: hasQuery || isEngineFiltered || isTagFiltered,
		}
	}, [search.engine, search.groupBy, search.q, search.tag, sortBy])

	const actions = useMemo<PlayFiltersActions>(() => {
		return {
			setQuery,
			setEngine,
			setTag,
			setGroupBy,
			setSortBy,
			resetFilters,
		}
	}, [resetFilters, setEngine, setGroupBy, setQuery, setTag])

	const value = useMemo<PlayFiltersContextValue>(() => {
		return { state, actions }
	}, [actions, state])

	return <PlayFiltersContext.Provider value={value}>{children}</PlayFiltersContext.Provider>
}

export const usePlayFilters = (): PlayFiltersContextValue => {
	const context = useContext(PlayFiltersContext)
	if (!context) {
		throw new Error("usePlayFilters must be used within PlayFiltersProvider")
	}
	return context
}
