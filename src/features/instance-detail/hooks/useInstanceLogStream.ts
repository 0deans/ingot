import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { InstanceLogLine } from "@/bindings"
import {
	useClearLiveInstanceLogs,
	useLiveInstanceLogs,
} from "@/features/instance-detail/api/instanceLogsApi"
import { useIsInstanceRunning } from "@/features/play/hooks/useInstanceRuntime"
import { rpc } from "@/shared/api/rpc"
import { isTauriRuntime } from "@/shared/lib/tauriCommands"

const MAX_LOG_LINES = 2500
const MAX_SEEN_SEQS = MAX_LOG_LINES * 2
const EMPTY_LINES: InstanceLogLine[] = []

const insertSortedBySeq = (lines: InstanceLogLine[], incoming: InstanceLogLine): void => {
	const len = lines.length
	if (len === 0 || incoming.seq > lines[len - 1].seq) {
		lines.push(incoming)
		return
	}
	let low = 0
	let high = len
	while (low < high) {
		const mid = Math.floor((low + high) / 2)
		if (lines[mid].seq < incoming.seq) {
			low = mid + 1
		} else {
			high = mid
		}
	}
	if (low < len && lines[low].seq === incoming.seq) {
		lines[low] = incoming
		return
	}
	lines.splice(low, 0, incoming)
}

export const useInstanceLogStream = (
	instanceId: string,
): {
	logs: InstanceLogLine[]
	isRunning: boolean
	isLoading: boolean
	isError: boolean
	error: unknown
	clearLogs: () => void
} => {
	const isRunning = useIsInstanceRunning(instanceId)
	const { data: initialLogs, isLoading, isError, error } = useLiveInstanceLogs(instanceId)
	const { mutate: mutateClearLiveLogs } = useClearLiveInstanceLogs()

	const pendingQueueRef = useRef<InstanceLogLine[]>([])
	const rafIdRef = useRef<number | null>(null)
	const seenSeqsRef = useRef<Set<number>>(new Set())

	const [streamState, setStreamState] = useState<{
		instanceId: string
		lines: InstanceLogLine[]
	}>({ instanceId, lines: [] })

	const streamedLines = streamState.instanceId === instanceId ? streamState.lines : EMPTY_LINES

	const logs = useMemo(() => {
		const base = initialLogs ?? EMPTY_LINES
		if (streamedLines.length === 0) {
			return base.length > MAX_LOG_LINES ? base.slice(-MAX_LOG_LINES) : base
		}
		if (base.length === 0) {
			return streamedLines.length > MAX_LOG_LINES
				? streamedLines.slice(-MAX_LOG_LINES)
				: streamedLines
		}

		const lastBaseSeq = base[base.length - 1].seq
		const firstStreamSeq = streamedLines[0].seq
		if (firstStreamSeq > lastBaseSeq) {
			const fastMerged = [...base, ...streamedLines]
			return fastMerged.length > MAX_LOG_LINES ? fastMerged.slice(-MAX_LOG_LINES) : fastMerged
		}

		const mergedBySeq = new Map<number, InstanceLogLine>()
		for (const line of base) {
			mergedBySeq.set(line.seq, line)
		}
		for (const line of streamedLines) {
			mergedBySeq.set(line.seq, line)
		}
		const merged = Array.from(mergedBySeq.values())
		merged.sort((a, b) => {
			return a.seq - b.seq
		})
		return merged.length > MAX_LOG_LINES ? merged.slice(-MAX_LOG_LINES) : merged
	}, [initialLogs, streamedLines])

	const clearLogs = useCallback(() => {
		pendingQueueRef.current = []
		seenSeqsRef.current.clear()
		setStreamState({ instanceId, lines: [] })
		mutateClearLiveLogs(instanceId)
	}, [instanceId, mutateClearLiveLogs])

	useEffect(() => {
		seenSeqsRef.current.clear()
		pendingQueueRef.current = []
		if (rafIdRef.current !== null) {
			cancelAnimationFrame(rafIdRef.current)
			rafIdRef.current = null
		}

		if (instanceId.length === 0 || !isTauriRuntime()) {
			return
		}

		let cancelled = false
		let unlistenSingle: (() => void) | undefined
		let unlistenBatch: (() => void) | undefined

		const flushPending = () => {
			rafIdRef.current = null
			const queued = pendingQueueRef.current
			if (queued.length === 0 || cancelled) {
				return
			}
			pendingQueueRef.current = []

			setStreamState((prev) => {
				const prevLines = prev.instanceId === instanceId ? prev.lines : []
				const lastPrevSeq = prevLines.length > 0 ? prevLines[prevLines.length - 1].seq : -1
				let isFastOrdered = true
				let expectedAfter = lastPrevSeq
				for (const line of queued) {
					if (line.seq <= expectedAfter) {
						isFastOrdered = false
						break
					}
					expectedAfter = line.seq
				}

				let nextLines: InstanceLogLine[]
				if (isFastOrdered) {
					nextLines = [...prevLines, ...queued]
				} else {
					nextLines = [...prevLines]
					for (const line of queued) {
						insertSortedBySeq(nextLines, line)
					}
				}

				if (nextLines.length > MAX_LOG_LINES) {
					nextLines = nextLines.slice(-MAX_LOG_LINES)
				}
				return { instanceId, lines: nextLines }
			})
		}

		const enqueueLines = (incoming: InstanceLogLine[]) => {
			let appended = false
			const seen = seenSeqsRef.current
			for (const line of incoming) {
				if (!seen.has(line.seq)) {
					seen.add(line.seq)
					if (seen.size > MAX_SEEN_SEQS) {
						const oldest = seen.values().next().value
						if (oldest !== undefined) {
							seen.delete(oldest)
						}
					}
					pendingQueueRef.current.push(line)
					appended = true
				}
			}
			if (appended && rafIdRef.current === null) {
				rafIdRef.current = requestAnimationFrame(flushPending)
			}
		}

		// Defer listener registration slightly so rapid tab-cycling past Logs doesn't churn Tauri IPC events.
		const subscribeTimer = window.setTimeout(() => {
			if (cancelled) {
				return
			}
			void rpc.events.on_instance_log
				.on((event) => {
					if (cancelled || event.instanceId !== instanceId) {
						return
					}
					enqueueLines([event.line])
				})
				.then((dispose) => {
					if (cancelled) {
						dispose()
					} else {
						unlistenSingle = dispose
					}
				})
				.catch((err: unknown) => {
					console.error("[Ingot] Failed to subscribe to on_instance_log:", err)
				})

			void rpc.events.on_instance_log_batch
				.on((event) => {
					if (cancelled || event.instanceId !== instanceId) {
						return
					}
					enqueueLines(event.lines)
				})
				.then((dispose) => {
					if (cancelled) {
						dispose()
					} else {
						unlistenBatch = dispose
					}
				})
				.catch((err: unknown) => {
					console.error("[Ingot] Failed to subscribe to on_instance_log_batch:", err)
				})
		}, 50)

		return () => {
			cancelled = true
			window.clearTimeout(subscribeTimer)
			if (rafIdRef.current !== null) {
				cancelAnimationFrame(rafIdRef.current)
				rafIdRef.current = null
			}
			pendingQueueRef.current = []
			if (unlistenSingle) {
				unlistenSingle()
			}
			if (unlistenBatch) {
				unlistenBatch()
			}
		}
	}, [instanceId])

	return {
		logs,
		isRunning,
		isLoading,
		isError,
		error,
		clearLogs,
	}
}
