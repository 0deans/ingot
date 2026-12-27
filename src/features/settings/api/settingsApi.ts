import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type IntegrationSettings, type SyncSettings, type WindowSettings } from "@/bindings"
import {
	clampMemoryRange,
	getPlatformMaxAllocatableMemoryMb,
} from "@/features/settings/lib/memoryAllocation"
import { STATIC_STALE_TIME_MS } from "@/shared/api/queryClient"
import { rpc } from "@/shared/api/rpc"
import { i18n } from "@/shared/i18n/i18n"
import { isAndroidApp } from "@/shared/lib/platform"

export const settingsKeys = {
	all: ["settings"] as const,
	systemMemory: () => {
		return [...settingsKeys.all, "systemMemory"] as const
	},
	memory: () => {
		return [...settingsKeys.all, "memory"] as const
	},
	launcherBehavior: () => {
		return [...settingsKeys.all, "launcherBehavior"] as const
	},
	window: () => {
		return [...settingsKeys.all, "window"] as const
	},
	sync: () => {
		return [...settingsKeys.all, "sync"] as const
	},
	integrations: () => {
		return [...settingsKeys.all, "integrations"] as const
	},
}

export const useIntegrationPreferences = () => {
	return useQuery({
		queryKey: settingsKeys.integrations(),
		queryFn: () => {
			return rpc.settings.get_integration_preferences()
		},
	})
}

export const useSetIntegrationPreferences = () => {
	const client = useQueryClient()
	return useMutation({
		mutationFn: (settings: IntegrationSettings) => {
			return rpc.settings.set_integration_preferences(settings)
		},
		onSuccess: (preferences) => {
			client.setQueryData(settingsKeys.integrations(), preferences)
		},
	})
}

export const systemMemoryQueryOptions = () => {
	return queryOptions({
		queryKey: settingsKeys.systemMemory(),
		queryFn: () => {
			return rpc.settings.get_system_memory()
		},
		staleTime: Number.POSITIVE_INFINITY,
	})
}

export const memorySettingsQueryOptions = () => {
	return queryOptions({
		queryKey: settingsKeys.memory(),
		queryFn: async () => {
			const [savedSettings, systemMemory] = await Promise.all([
				rpc.settings.get_memory_settings(),
				rpc.settings.get_system_memory(),
			])
			const maxAllocatableMemoryMb = getPlatformMaxAllocatableMemoryMb(
				systemMemory.totalMb,
				isAndroidApp(),
			)
			if (maxAllocatableMemoryMb === 0) {
				throw new Error(i18n.t("errors.deviceMemoryUnavailable"))
			}

			const safeSettings = clampMemoryRange(savedSettings, maxAllocatableMemoryMb)
			const settingsMatchDevice =
				safeSettings.minRamMb === savedSettings.minRamMb &&
				safeSettings.maxRamMb === savedSettings.maxRamMb
			if (settingsMatchDevice) {
				return savedSettings
			}

			return rpc.settings.set_memory_settings(safeSettings.minRamMb, safeSettings.maxRamMb)
		},
		staleTime: STATIC_STALE_TIME_MS,
	})
}

export const launcherBehaviorQueryOptions = () => {
	return queryOptions({
		queryKey: settingsKeys.launcherBehavior(),
		queryFn: () => {
			return rpc.settings.get_launcher_behavior()
		},
		staleTime: STATIC_STALE_TIME_MS,
	})
}

export const windowSettingsQueryOptions = () => {
	return queryOptions({
		queryKey: settingsKeys.window(),
		queryFn: () => {
			return rpc.settings.get_window_settings()
		},
		staleTime: STATIC_STALE_TIME_MS,
	})
}

export const syncSettingsQueryOptions = () => {
	return queryOptions({
		queryKey: settingsKeys.sync(),
		queryFn: () => {
			return rpc.settings.get_sync_settings()
		},
		staleTime: STATIC_STALE_TIME_MS,
	})
}

export const useSystemMemory = (enabled = true) => {
	return useQuery({ ...systemMemoryQueryOptions(), enabled })
}

export const useMemorySettings = (enabled = true) => {
	return useQuery({ ...memorySettingsQueryOptions(), enabled })
}

export const useSetMemorySettings = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { minRamMb: number; maxRamMb: number }) => {
			return rpc.settings.set_memory_settings(input.minRamMb, input.maxRamMb)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(settingsKeys.memory(), updated)
		},
	})
}

export const useLauncherBehavior = (enabled = true) => {
	return useQuery({ ...launcherBehaviorQueryOptions(), enabled })
}

export const useSetLauncherBehavior = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (behavior: string) => {
			return rpc.settings.set_launcher_behavior(behavior)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(settingsKeys.launcherBehavior(), updated)
		},
	})
}

export const useWindowSettings = (enabled = true) => {
	return useQuery({ ...windowSettingsQueryOptions(), enabled })
}

export const useSetWindowSettings = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (settings: WindowSettings) => {
			return rpc.settings.set_window_settings(settings)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(settingsKeys.window(), updated)
		},
	})
}

export const useSyncSettings = () => {
	return useQuery(syncSettingsQueryOptions())
}

export const useSetSyncSettings = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (settings: SyncSettings) => {
			return rpc.settings.set_sync_settings(settings)
		},
		onSuccess: (updated) => {
			queryClient.setQueryData(settingsKeys.sync(), updated)
		},
	})
}
