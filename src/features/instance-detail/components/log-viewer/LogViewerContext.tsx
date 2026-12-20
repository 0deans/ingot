import {
	createContext,
	type ReactNode,
	startTransition,
	useCallback,
	useContext,
	useDeferredValue,
	useMemo,
	useState,
} from "react"
import type { InstanceLogFileSummary, LogFileKind } from "@/bindings"
import {
	useInstanceLogFileContent,
	useInstanceLogFiles,
} from "@/features/instance-detail/api/instanceLogsApi"
import {
	filterLogLines,
	type LogLevelFilter,
	type LogSourceMode,
	type ParsedDisplayLine,
	parseFileLines,
	parseLiveLine,
	type SelectedLogFile,
} from "@/features/instance-detail/components/log-viewer/logModel"
import { useLogShareActions } from "@/features/instance-detail/components/log-viewer/useLogShareActions"
import { useInstanceLogStream } from "@/features/instance-detail/hooks/useInstanceLogStream"

export interface LogSourceSlice {
	mode: LogSourceMode
	setMode: (mode: LogSourceMode) => void
	isRunning: boolean
	clearLogs: () => void
	logFiles: InstanceLogFileSummary[]
	isFilesListError: boolean
	selectedFile: SelectedLogFile | null
	setSelectedFile: (file: SelectedLogFile) => void
	activeKind: LogFileKind
	activeFileName: string
	totalSourceLines: number
	filteredLines: ParsedDisplayLine[]
	hasContent: boolean
	isLoading: boolean
	error: unknown
}

export interface LogFiltersSlice {
	searchQuery: string
	setSearchQuery: (query: string) => void
	levelFilter: LogLevelFilter
	setLevelFilter: (level: LogLevelFilter) => void
}

export interface LogViewportSlice {
	autoScroll: boolean
	setAutoScroll: (nextValue: boolean) => void
	toggleAutoScroll: () => void
	wrapLines: boolean
	toggleWrapLines: () => void
	isExpanded: boolean
	toggleExpanded: () => void
}

export interface LogShareSlice {
	copied: boolean
	isUploading: boolean
	uploadedUrl: string | null
	bannerUrl: string | null
	bannerCopied: boolean
	copyLogs: () => void
	uploadPaste: () => void
	openLocation: () => void
	dismissUploadedUrl: () => void
}

export interface LogViewerContextValue {
	source: LogSourceSlice
	filters: LogFiltersSlice
	viewport: LogViewportSlice
	share: LogShareSlice
}

const LogViewerContext = createContext<LogViewerContextValue | null>(null)

interface LogViewerProviderProps {
	instanceId: string
	children: ReactNode
}

const resolveActiveError = (params: {
	sourceMode: LogSourceMode
	isLiveError: boolean
	liveError: unknown
	isFilesListError: boolean
	filesListError: unknown
	isFileError: boolean
	fileError: unknown
}): unknown => {
	if (params.sourceMode === "live") {
		if (params.isLiveError) {
			return params.liveError
		}
		return null
	}
	if (params.isFilesListError) {
		return params.filesListError
	}
	if (params.isFileError) {
		return params.fileError
	}
	return null
}

export const LogViewerProvider = ({ instanceId, children }: LogViewerProviderProps) => {
	const [sourceMode, setSourceModeState] = useState<LogSourceMode>("live")
	const [selectedFile, setSelectedFile] = useState<SelectedLogFile | null>(null)
	const [searchQuery, setSearchQuery] = useState("")
	const [levelFilter, setLevelFilterState] = useState<LogLevelFilter>("ALL")
	const [autoScroll, setAutoScroll] = useState(true)
	const [wrapLines, setWrapLines] = useState(true)
	const [isExpanded, setIsExpanded] = useState(false)

	const deferredSearchQuery = useDeferredValue(searchQuery)

	const {
		logs,
		isRunning,
		isLoading: isLiveLoading,
		isError: isLiveError,
		error: liveError,
		clearLogs,
	} = useInstanceLogStream(instanceId)
	const {
		data: logFiles,
		isLoading: isFilesListLoading,
		isError: isFilesListError,
		error: filesListError,
	} = useInstanceLogFiles(instanceId, sourceMode === "files")

	const firstFile = sourceMode === "files" ? logFiles?.[0] : undefined
	const defaultSelectedFile: SelectedLogFile | null = firstFile
		? { kind: firstFile.kind, fileName: firstFile.fileName }
		: null
	const effectiveSelectedFile = selectedFile ?? defaultSelectedFile

	const activeKind: LogFileKind = effectiveSelectedFile?.kind ?? "log"
	const activeFileName = effectiveSelectedFile?.fileName ?? ""
	const {
		data: fileContent,
		isLoading: isFileLoading,
		isError: isFileError,
		error: fileError,
	} = useInstanceLogFileContent(
		instanceId,
		activeKind,
		activeFileName,
		sourceMode === "files" && activeFileName.length > 0,
	)

	const parsedLiveLines = useMemo<ParsedDisplayLine[]>(() => {
		return logs.map(parseLiveLine)
	}, [logs])

	const parsedFileLines = useMemo<ParsedDisplayLine[]>(() => {
		return parseFileLines(fileContent)
	}, [fileContent])

	const activeSourceLines = sourceMode === "live" ? parsedLiveLines : parsedFileLines

	const filteredLines = useMemo<ParsedDisplayLine[]>(() => {
		return filterLogLines(activeSourceLines, levelFilter, deferredSearchQuery)
	}, [activeSourceLines, deferredSearchQuery, levelFilter])

	const shareHook = useLogShareActions({
		instanceId,
		sourceMode,
		activeKind,
		activeFileName,
		logs,
		fileRawContent: fileContent?.raw ?? "",
		filteredLines,
	})

	const setMode = useCallback((nextMode: LogSourceMode) => {
		startTransition(() => {
			setSourceModeState(nextMode)
		})
	}, [])

	const setLevelFilter = useCallback((nextLevel: LogLevelFilter) => {
		startTransition(() => {
			setLevelFilterState(nextLevel)
		})
	}, [])

	const toggleAutoScroll = useCallback(() => {
		setAutoScroll((prev) => {
			return !prev
		})
	}, [])

	const toggleWrapLines = useCallback(() => {
		setWrapLines((prev) => {
			return !prev
		})
	}, [])

	const toggleExpanded = useCallback(() => {
		setIsExpanded((prev) => {
			return !prev
		})
	}, [])

	const copyLogs = useCallback(() => {
		void shareHook.actions.copyLogs()
	}, [shareHook.actions])

	const uploadPaste = useCallback(() => {
		void shareHook.actions.uploadPaste()
	}, [shareHook.actions])

	const hasContent =
		sourceMode === "live" ? logs.length > 0 : (fileContent?.raw.trim().length ?? 0) > 0
	const activeError = resolveActiveError({
		sourceMode,
		isLiveError,
		liveError,
		isFilesListError,
		filesListError,
		isFileError,
		fileError,
	})
	const isActiveLoading =
		sourceMode === "live"
			? isLiveLoading
			: isFilesListLoading || (activeFileName.length > 0 && isFileLoading)

	const source = useMemo<LogSourceSlice>(() => {
		return {
			mode: sourceMode,
			setMode,
			isRunning,
			clearLogs,
			logFiles: logFiles ?? [],
			isFilesListError,
			selectedFile: effectiveSelectedFile,
			setSelectedFile,
			activeKind,
			activeFileName,
			totalSourceLines: activeSourceLines.length,
			filteredLines,
			hasContent,
			isLoading: isActiveLoading,
			error: activeError,
		}
	}, [
		activeError,
		activeFileName,
		activeKind,
		activeSourceLines.length,
		clearLogs,
		effectiveSelectedFile,
		filteredLines,
		hasContent,
		isActiveLoading,
		isFilesListError,
		isRunning,
		logFiles,
		setMode,
		sourceMode,
	])

	const filters = useMemo<LogFiltersSlice>(() => {
		return {
			searchQuery,
			setSearchQuery,
			levelFilter,
			setLevelFilter,
		}
	}, [levelFilter, searchQuery, setLevelFilter])

	const viewport = useMemo<LogViewportSlice>(() => {
		return {
			autoScroll,
			setAutoScroll,
			toggleAutoScroll,
			wrapLines,
			toggleWrapLines,
			isExpanded,
			toggleExpanded,
		}
	}, [autoScroll, isExpanded, toggleAutoScroll, toggleExpanded, toggleWrapLines, wrapLines])

	const share = useMemo<LogShareSlice>(() => {
		return {
			copied: shareHook.state.copied,
			isUploading: shareHook.state.isUploading,
			uploadedUrl: shareHook.state.uploadedUrl,
			bannerUrl: shareHook.state.bannerUrl,
			bannerCopied: shareHook.state.bannerCopied,
			copyLogs,
			uploadPaste,
			openLocation: shareHook.actions.openLocation,
			dismissUploadedUrl: shareHook.actions.dismissUploadedUrl,
		}
	}, [
		copyLogs,
		shareHook.actions.dismissUploadedUrl,
		shareHook.actions.openLocation,
		shareHook.state.bannerCopied,
		shareHook.state.bannerUrl,
		shareHook.state.copied,
		shareHook.state.isUploading,
		shareHook.state.uploadedUrl,
		uploadPaste,
	])

	const contextValue = useMemo<LogViewerContextValue>(() => {
		return {
			source,
			filters,
			viewport,
			share,
		}
	}, [filters, share, source, viewport])

	return <LogViewerContext.Provider value={contextValue}>{children}</LogViewerContext.Provider>
}

export const useLogViewer = (): LogViewerContextValue => {
	const value = useContext(LogViewerContext)
	if (!value) {
		throw new Error("useLogViewer must be used within a LogViewerProvider")
	}
	return value
}
