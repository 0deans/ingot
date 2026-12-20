import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstanceLogLine, LogFileKind } from "@/bindings"
import {
	useOpenInstanceLogLocation,
	useSanitizeLogText,
	useUploadLogPaste,
} from "@/features/instance-detail/api/instanceLogsApi"
import type {
	LogSourceMode,
	ParsedDisplayLine,
} from "@/features/instance-detail/components/log-viewer/logModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { toast } from "@/shared/ui/sonner"

interface UseLogShareActionsParams {
	instanceId: string
	sourceMode: LogSourceMode
	activeKind: LogFileKind
	activeFileName: string
	logs: InstanceLogLine[]
	fileRawContent: string
	filteredLines: ParsedDisplayLine[]
}

export const useLogShareActions = ({
	instanceId,
	sourceMode,
	activeKind,
	activeFileName,
	logs,
	fileRawContent,
	filteredLines,
}: UseLogShareActionsParams) => {
	const { t } = useTranslation()
	const sanitizeMutation = useSanitizeLogText()
	const uploadMutation = useUploadLogPaste()
	const openLocationMutation = useOpenInstanceLogLocation()

	const copyTimerRef = useRef<number | null>(null)

	const [copied, setCopied] = useState(false)
	const [bannerState, setBannerState] = useState<{
		url: string | null
		visible: boolean
		copied: boolean
	}>({
		url: null,
		visible: false,
		copied: false,
	})

	const handleCopyLogs = useCallback(async () => {
		const rawLines = filteredLines.map((line) => {
			return line.raw
		})
		const text = rawLines.join("\n")
		if (text.trim().length === 0) {
			return
		}
		try {
			await navigator.clipboard.writeText(text)
			setCopied(true)
			if (copyTimerRef.current !== null) {
				window.clearTimeout(copyTimerRef.current)
			}
			copyTimerRef.current = window.setTimeout(() => {
				copyTimerRef.current = null
				setCopied(false)
			}, 1600)
			toast.success(t("instanceDetail.logs.copied"))
		} catch (err: unknown) {
			toast.error(t("instanceDetail.logs.copyError"), {
				description: getApiErrorMessage(err, t("instanceDetail.logs.copyError")),
			})
		}
	}, [filteredLines, t])

	const handleUploadPaste = useCallback(async () => {
		let rawText = fileRawContent
		if (sourceMode === "live") {
			const liveLines = logs.map((line) => {
				return line.raw
			})
			rawText = liveLines.join("\n")
		}

		if (rawText.trim().length === 0) {
			return
		}

		try {
			const sanitized = await sanitizeMutation.mutateAsync(rawText)
			const result = await uploadMutation.mutateAsync({
				content: sanitized,
				provider: "mclogs",
			})
			let copiedUrl = false
			try {
				await navigator.clipboard.writeText(result.url)
				copiedUrl = true
			} catch {
				// Clipboard write may fail if window is unfocused or unsupported in WebView
			}
			setBannerState({ url: result.url, visible: true, copied: copiedUrl })
		} catch (err: unknown) {
			toast.error(t("instanceDetail.logs.shareError"), {
				description: getApiErrorMessage(err, t("instanceDetail.logs.shareError")),
			})
		}
	}, [fileRawContent, logs, sanitizeMutation, sourceMode, t, uploadMutation])

	const handleOpenLocation = useCallback(() => {
		openLocationMutation.mutate({
			instanceId,
			kind: sourceMode === "files" ? activeKind : null,
			fileName: sourceMode === "files" && activeFileName ? activeFileName : null,
		})
	}, [activeFileName, activeKind, instanceId, openLocationMutation, sourceMode])

	const handleDismissUploadedUrl = useCallback(() => {
		setBannerState((prev) => {
			return { ...prev, visible: false }
		})
	}, [])

	const actions = useMemo(() => {
		return {
			copyLogs: handleCopyLogs,
			uploadPaste: handleUploadPaste,
			openLocation: handleOpenLocation,
			dismissUploadedUrl: handleDismissUploadedUrl,
		}
	}, [handleCopyLogs, handleDismissUploadedUrl, handleOpenLocation, handleUploadPaste])

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) {
				window.clearTimeout(copyTimerRef.current)
				copyTimerRef.current = null
			}
		}
	}, [])

	const isUploading = sanitizeMutation.isPending || uploadMutation.isPending
	const uploadedUrl = bannerState.visible ? bannerState.url : null
	const bannerUrl = bannerState.url

	return {
		state: {
			copied,
			isUploading,
			uploadedUrl,
			bannerUrl,
			bannerCopied: bannerState.copied,
		},
		actions,
	}
}
