import { create } from "zustand"

export interface ActiveContentInstall {
	taskId: string
	kind: "modpack" | "content"
	projectKey: string
	projectType: string
	title: string
	subtitle: string
	trackingId?: string
	instanceId?: string
	packName?: string
	filename: string
	startedAt: number
}

interface ContentInstallStoreState {
	activeInstalls: Record<string, ActiveContentInstall>
	registerInstall: (install: ActiveContentInstall) => void
	removeInstall: (taskId: string) => void
}

export const buildContentProjectKey = (source: string, projectId: string): string => {
	return `${source}:${projectId}`
}

export const buildPackTrackingId = (name: string): string => {
	return `installing:${name.trim()}`
}

export const buildPackTaskId = (name: string): string => {
	return `installing:${name.trim().toLowerCase()}`
}

export const buildFileTaskId = (instanceId: string, filename: string): string => {
	return `content-install:${instanceId}:${filename.toLowerCase()}`
}

export const resolveInstallProgressPct = (percentage: number | null | undefined): number | null => {
	if (percentage === null || percentage === undefined || Number.isNaN(percentage)) {
		return null
	}
	return Math.min(100, Math.max(0, Math.round(percentage)))
}

export const findActiveInstallForProject = (
	activeInstalls: Record<string, ActiveContentInstall>,
	projectKey: string,
): ActiveContentInstall | undefined => {
	return Object.values(activeInstalls).find((install) => {
		return install.projectKey === projectKey
	})
}

export const useContentInstallStore = create<ContentInstallStoreState>((set) => {
	return {
		activeInstalls: {},
		registerInstall: (install) => {
			set((state) => {
				return {
					activeInstalls: {
						...state.activeInstalls,
						[install.taskId]: install,
					},
				}
			})
		},
		removeInstall: (taskId) => {
			set((state) => {
				if (!(taskId in state.activeInstalls)) {
					return state
				}
				const next = { ...state.activeInstalls }
				delete next[taskId]
				return { activeInstalls: next }
			})
		},
	}
})
