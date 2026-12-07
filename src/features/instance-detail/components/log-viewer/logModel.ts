import type { InstanceLogFileContent, InstanceLogLine, LogFileKind } from "@/bindings"

export type LogSourceMode = "live" | "files"
export type LogLevelFilter = "ALL" | "INFO" | "WARN" | "ERROR"
export type NormalizedLevel = "error" | "fatal" | "warn" | "info" | "debug"

export interface SelectedLogFile {
	kind: LogFileKind
	fileName: string
}

export interface ParsedDisplayLine {
	key: string | number
	raw: string
	lower: string
	level: NormalizedLevel
}

export const LEVEL_CLASS: Record<NormalizedLevel, string> = {
	error: "text-destructive",
	fatal: "text-destructive font-semibold",
	warn: "text-amber-700 dark:text-amber-400",
	info: "text-foreground/85",
	debug: "text-muted-foreground",
}

const LOG_LEVEL_PATTERN =
	/\b(FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b|(?:Caused by:|Exception|Error:)/i

export const inferLineLevel = (raw: string): NormalizedLevel => {
	const match = LOG_LEVEL_PATTERN.exec(raw)
	if (!match) {
		return "info"
	}
	const token = (match[1] ?? "").toUpperCase()
	if (token === "FATAL") {
		return "fatal"
	}
	if (token === "ERROR" || match[1] === undefined) {
		return "error"
	}
	if (token === "WARN" || token === "WARNING") {
		return "warn"
	}
	if (token === "DEBUG" || token === "TRACE") {
		return "debug"
	}
	return "info"
}

export const normalizeLineLevel = (level: string): NormalizedLevel => {
	const upper = level.toUpperCase()
	if (upper === "FATAL") {
		return "fatal"
	}
	if (upper === "ERROR") {
		return "error"
	}
	if (upper === "WARN" || upper === "WARNING") {
		return "warn"
	}
	if (upper === "DEBUG" || upper === "TRACE") {
		return "debug"
	}
	return "info"
}

export const matchesLevelFilter = (level: NormalizedLevel, filter: LogLevelFilter): boolean => {
	if (filter === "ALL") {
		return true
	}
	if (filter === "ERROR") {
		return level === "error" || level === "fatal"
	}
	if (filter === "WARN") {
		return level === "warn"
	}
	return level === "info"
}

const PARSED_LIVE_LINE_CACHE = new WeakMap<InstanceLogLine, ParsedDisplayLine>()

export const parseLiveLine = (line: InstanceLogLine): ParsedDisplayLine => {
	const cached = PARSED_LIVE_LINE_CACHE.get(line)
	if (cached) {
		return cached
	}
	const parsed: ParsedDisplayLine = {
		key: line.seq,
		raw: line.raw,
		lower: line.raw.toLowerCase(),
		level: normalizeLineLevel(line.level),
	}
	PARSED_LIVE_LINE_CACHE.set(line, parsed)
	return parsed
}

export const parseFileLines = (
	fileContent: InstanceLogFileContent | undefined,
): ParsedDisplayLine[] => {
	if (!fileContent) {
		return []
	}
	if (fileContent.lines.length >= 2) {
		return fileContent.lines.map((line, index) => {
			return {
				key: `${line.seq}-${index}`,
				raw: line.raw,
				lower: line.raw.toLowerCase(),
				level: normalizeLineLevel(line.level),
			}
		})
	}
	const splitLines = fileContent.raw.split(/\r?\n/)
	return splitLines.map((raw, index) => {
		return {
			key: index,
			raw,
			lower: raw.toLowerCase(),
			level: inferLineLevel(raw),
		}
	})
}

export const filterLogLines = (
	lines: ParsedDisplayLine[],
	levelFilter: LogLevelFilter,
	searchQuery: string,
): ParsedDisplayLine[] => {
	const query = searchQuery.trim().toLowerCase()
	if (levelFilter === "ALL" && query.length === 0) {
		return lines
	}
	return lines.filter((line) => {
		if (!matchesLevelFilter(line.level, levelFilter)) {
			return false
		}
		if (query.length === 0) {
			return true
		}
		return line.lower.includes(query)
	})
}

export const parseSelectedFileValue = (value: string): SelectedLogFile | null => {
	const [kind, ...rest] = value.split(":")
	const fileName = rest.join(":")
	if ((kind === "log" || kind === "crashReport") && fileName.length > 0) {
		return { kind, fileName }
	}
	return null
}
