import {
	keepPreviousData,
	queryOptions,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query"
import {
	type ContentCategory,
	type ContentListResult,
	type ContentUpdateCandidate,
} from "@/bindings"
import { rpc } from "@/shared/api/rpc"

export const instanceContentKeys = {
	all: ["instanceContent"] as const,
	list: (instanceId: string, category: ContentCategory) => {
		return [...instanceContentKeys.all, "list", instanceId, category] as const
	},
	updates: (instanceId: string, category: ContentCategory) => {
		return [...instanceContentKeys.all, "updates", instanceId, category] as const
	},
}

export const instanceContentQueryOptions = (instanceId: string, category: ContentCategory) => {
	return queryOptions({
		queryKey: instanceContentKeys.list(instanceId, category),
		queryFn: () => {
			return rpc.instances.content.list_instance_content(instanceId, category)
		},
		enabled: instanceId.length > 0,
		staleTime: 60_000,
		placeholderData: keepPreviousData,
	})
}

export const useInstanceContent = (instanceId: string, category: ContentCategory) => {
	return useQuery(instanceContentQueryOptions(instanceId, category))
}

export const useCheckContentUpdates = () => {
	return useMutation({
		mutationFn: (input: { instanceId: string; category: ContentCategory }) => {
			return rpc.instances.content.check_content_updates(input.instanceId, input.category)
		},
	})
}

export const useApplyContentUpdates = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: {
			instanceId: string
			category: ContentCategory
			selections: ContentUpdateCandidate[]
		}) => {
			return rpc.instances.content.apply_content_updates(
				input.instanceId,
				input.category,
				input.selections,
			)
		},
		onSuccess: (_data, variables) => {
			void queryClient.invalidateQueries({
				queryKey: instanceContentKeys.list(variables.instanceId, variables.category),
			})
		},
	})
}

export const useIdentifyInstanceContent = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { instanceId: string; category: ContentCategory }) => {
			return rpc.instances.content.identify_instance_content(input.instanceId, input.category)
		},
		onSuccess: (_data, variables) => {
			void queryClient.invalidateQueries({
				queryKey: instanceContentKeys.list(variables.instanceId, variables.category),
			})
		},
	})
}

const toggleFileNameForState = (fileName: string, enabled: boolean): string => {
	if (enabled) {
		if (fileName.endsWith(".disabled")) {
			return fileName.slice(0, -".disabled".length)
		}
		return fileName
	}
	if (fileName.endsWith(".disabled")) {
		return fileName
	}
	return `${fileName}.disabled`
}

export const useSetContentEnabled = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: {
			instanceId: string
			category: ContentCategory
			fileName: string
			enabled: boolean
		}) => {
			return rpc.instances.content.set_content_enabled(
				input.instanceId,
				input.category,
				input.fileName,
				input.enabled,
			)
		},
		onMutate: async (variables) => {
			const queryKey = instanceContentKeys.list(variables.instanceId, variables.category)
			await queryClient.cancelQueries({ queryKey })
			const previous = queryClient.getQueryData<ContentListResult>(queryKey)

			if (previous) {
				const nextItems = previous.items.map((item) => {
					if (item.fileName !== variables.fileName) {
						return item
					}
					return {
						...item,
						fileName: toggleFileNameForState(item.fileName, variables.enabled),
						state: variables.enabled ? ("enabled" as const) : ("disabled" as const),
					}
				})
				queryClient.setQueryData<ContentListResult>(queryKey, {
					...previous,
					items: nextItems,
				})
			}

			return { previous, queryKey }
		},
		onError: (_err, _variables, context) => {
			if (context?.previous) {
				queryClient.setQueryData(context.queryKey, context.previous)
			}
		},
		onSettled: (_data, _err, variables) => {
			void queryClient.invalidateQueries({
				queryKey: instanceContentKeys.list(variables.instanceId, variables.category),
			})
		},
	})
}

export const useSetContentEnabledBulk = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: {
			instanceId: string
			category: ContentCategory
			fileNames: string[]
			enabled: boolean
		}) => {
			return rpc.instances.content.set_content_enabled_bulk(
				input.instanceId,
				input.category,
				input.fileNames,
				input.enabled,
			)
		},
		onMutate: async (variables) => {
			const queryKey = instanceContentKeys.list(variables.instanceId, variables.category)
			await queryClient.cancelQueries({ queryKey })
			const previous = queryClient.getQueryData<ContentListResult>(queryKey)
			const targetSet = new Set(variables.fileNames)

			if (previous) {
				const nextItems = previous.items.map((item) => {
					if (!targetSet.has(item.fileName)) {
						return item
					}
					return {
						...item,
						fileName: toggleFileNameForState(item.fileName, variables.enabled),
						state: variables.enabled ? ("enabled" as const) : ("disabled" as const),
					}
				})
				queryClient.setQueryData<ContentListResult>(queryKey, {
					...previous,
					items: nextItems,
				})
			}

			return { previous, queryKey }
		},
		onError: (_err, _variables, context) => {
			if (context?.previous) {
				queryClient.setQueryData(context.queryKey, context.previous)
			}
		},
		onSettled: (_data, _err, variables) => {
			void queryClient.invalidateQueries({
				queryKey: instanceContentKeys.list(variables.instanceId, variables.category),
			})
		},
	})
}

export const useDeleteContent = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { instanceId: string; category: ContentCategory; fileNames: string[] }) => {
			return rpc.instances.content.delete_content(input.instanceId, input.category, input.fileNames)
		},
		onMutate: async (variables) => {
			const queryKey = instanceContentKeys.list(variables.instanceId, variables.category)
			await queryClient.cancelQueries({ queryKey })
			const previous = queryClient.getQueryData<ContentListResult>(queryKey)
			const targetSet = new Set(variables.fileNames)

			if (previous) {
				const nextItems = previous.items.filter((item) => {
					return !targetSet.has(item.fileName)
				})
				queryClient.setQueryData<ContentListResult>(queryKey, {
					...previous,
					items: nextItems,
				})
			}

			return { previous, queryKey }
		},
		onError: (_err, _variables, context) => {
			if (context?.previous) {
				queryClient.setQueryData(context.queryKey, context.previous)
			}
		},
		onSettled: (_data, _err, variables) => {
			void queryClient.invalidateQueries({
				queryKey: instanceContentKeys.list(variables.instanceId, variables.category),
			})
		},
	})
}

export const useOpenContentFolder = () => {
	return useMutation({
		mutationFn: (input: {
			instanceId: string
			category: ContentCategory
			world: string | null
		}) => {
			return rpc.instances.content.open_content_folder(
				input.instanceId,
				input.category,
				input.world,
			)
		},
	})
}

export const useImportLocalContentFile = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { instanceId: string; category: ContentCategory; filePath: string }) => {
			return rpc.instances.content.import_local_content_file(
				input.instanceId,
				input.category,
				input.filePath,
			)
		},
		onSuccess: (_data, variables) => {
			void queryClient.invalidateQueries({
				queryKey: instanceContentKeys.list(variables.instanceId, variables.category),
			})
		},
	})
}
