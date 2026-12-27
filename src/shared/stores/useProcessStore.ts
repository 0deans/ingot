import { create } from "zustand"
import type { ModLoaderType, ServerCoreType, ServerStatus } from "@/bindings"
import { formatGigabytes, formatPercent } from "@/shared/i18n/formatters"
import { i18n } from "@/shared/i18n/i18n"
import { COLOR_TAGS, type GameInstance } from "@/shared/stores/useInstancesStore"

export type ProcessKind = "instance" | "server" | "download"

export interface ProcessProgress {
	phase: string
	detail: string
	percentage: number | null
}

export interface RunningProcess {
	id: string
	name: string
	kind: ProcessKind
	engine: string
	account: string
	pid: number
	ram: string
	ramMb?: number
	playersLabel?: string
	cpu: string
	uptime: string
	colorDot: string
	logs: string[]
	serverStatus?: ServerStatus
	icon?: string | null
	loader?: ModLoaderType
	serverId?: string
	serverCore?: ServerCoreType
	progress?: ProcessProgress
	launchInstanceId?: string
	isPendingInstall?: boolean
}

const INITIAL_RUNNING_PROCESSES: RunningProcess[] = []

interface LaunchRequest {
	instance: GameInstance
	username: string
	ramGb: number
}

export interface ProcessState {
	runningProcesses: RunningProcess[]
	isLaunching: boolean
	launchInstance: (req: LaunchRequest) => void
	stopProcess: (id: string) => void
	stopAllProcesses: () => void
	spawnMockProcess: (
		customName?: string,
		kind?: ProcessKind,
		engine?: string,
		username?: string,
	) => void
}

export const findProcessByName = (
	processes: RunningProcess[],
	name: string,
): RunningProcess | undefined => {
	return processes.find((proc) => {
		return proc.name === name
	})
}

export const selectProcessByName = (name: string) => {
	return (state: ProcessState): RunningProcess | undefined => {
		return findProcessByName(state.runningProcesses, name)
	}
}

let launchTimerId: number | null = null

export const useProcessStore = create<ProcessState>((set, get) => {
	return {
		runningProcesses: INITIAL_RUNNING_PROCESSES,
		isLaunching: false,
		launchInstance: ({ instance, username, ramGb }) => {
			if (get().isLaunching) {
				return
			}
			set({ isLaunching: true })
			if (launchTimerId !== null) {
				window.clearTimeout(launchTimerId)
			}
			launchTimerId = window.setTimeout(() => {
				launchTimerId = null
				set((state) => {
					const alreadyRunning = state.runningProcesses.some((proc) => {
						return proc.name === instance.name
					})
					if (alreadyRunning) {
						return { isLaunching: false }
					}

					const isHorizon = instance.engine === "Horizon"
					const mockRamGb = isHorizon ? 0.9 : Math.min(ramGb, 6) + 0.2
					const nextProc: RunningProcess = {
						id: `proc-${crypto.randomUUID()}`,
						name: instance.name,
						kind: "instance",
						engine: instance.engine,
						account: username,
						pid: Math.floor(10000 + Math.random() * 40000),
						ram: formatGigabytes(mockRamGb, undefined, {
							minimumFractionDigits: 1,
							maximumFractionDigits: 1,
						}),
						ramMb: Math.round(mockRamGb * 1024),
						cpu: formatPercent(isHorizon ? 0.048 : 0.164, undefined, {
							minimumFractionDigits: 1,
							maximumFractionDigits: 1,
						}),
						uptime: "00:00:04",
						colorDot: COLOR_TAGS[instance.colorTag].dot,
						logs: [
							`[ingot-supervisor/INFO]: Spawning ${instance.name} as ${username}`,
							"[runtime/INFO]: Verified SHA-1 assets in 140ms (Streaming Tokio I/O)",
							"[client/INFO]: OpenGL / Vulkan swapchain ready.",
						],
					}
					return {
						isLaunching: false,
						runningProcesses: [nextProc, ...state.runningProcesses],
					}
				})
			}, 900)
		},
		stopProcess: (id) => {
			set((state) => {
				const nextProcesses = state.runningProcesses.filter((proc) => {
					return proc.id !== id
				})

				return { runningProcesses: nextProcesses }
			})
		},
		stopAllProcesses: () => {
			set({ runningProcesses: [] })
		},
		spawnMockProcess: (
			customName,
			kind = "instance",
			engine = "Horizon",
			username = "Alex_Craft",
		) => {
			set((state) => {
				const count = state.runningProcesses.length
				const defaultName =
					kind === "server"
						? i18n.t("shell.processes.defaultServerName", {
								index: count + 1,
							})
						: i18n.t("shell.processes.defaultInstanceName", {
								index: count + 1,
							})
				const pid = Math.floor(10000 + Math.random() * 50000)
				const nextProc: RunningProcess = {
					id: `proc-${crypto.randomUUID()}`,
					name: customName ?? defaultName,
					kind,
					engine,
					account:
						kind === "server"
							? i18n.t("shell.processes.serverPortStatus", {
									port: 25565 + count,
									online: 1,
									max: 20,
								})
							: username,
					pid,
					ram: formatGigabytes(kind === "server" ? 2.0 : 1.4, undefined, {
						minimumFractionDigits: 1,
						maximumFractionDigits: 1,
					}),
					ramMb: kind === "server" ? 2048 : 1434,
					playersLabel:
						kind === "server"
							? i18n.t("shell.processes.playersRatio", { online: 1, max: 20 })
							: undefined,
					cpu: formatPercent(0.052, undefined, {
						minimumFractionDigits: 1,
						maximumFractionDigits: 1,
					}),
					uptime: "00:00:01",
					colorDot: kind === "server" ? "bg-cyan-400" : "bg-emerald-400",
					logs: [
						`[ingot-supervisor/INFO]: Process started (PID ${pid})`,
						"[stdout]: Ready and listening for connections.",
					],
				}
				return {
					runningProcesses: [nextProc, ...state.runningProcesses],
				}
			})
		},
	}
})

export const calculateTotalProcessRamMb = (processes: readonly RunningProcess[]): number => {
	return processes.reduce((sum, proc) => {
		if (typeof proc.ramMb === "number" && Number.isFinite(proc.ramMb)) {
			return sum + Math.round(proc.ramMb)
		}
		const match = /^([\d.]+)\s*(GB|MB)/i.exec(proc.ram)
		if (!match) {
			return sum
		}
		const numeric = Number(match[1])
		if (Number.isNaN(numeric)) {
			return sum
		}
		const unit = match[2]?.toUpperCase()
		if (unit === "GB") {
			return sum + Math.round(numeric * 1024)
		}
		return sum + Math.round(numeric)
	}, 0)
}
