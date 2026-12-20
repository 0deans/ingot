import {
	keepPreviousData,
	queryOptions,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query"
import { instanceContentKeys } from "@/features/instance-detail/api/instanceContentApi"
import { resolveLegacyContentId } from "@/features/modpacks/contentIdentity"
import { buildContentSearchParams } from "@/features/modpacks/contentSearchParams"
import type { ModpacksRouteSearch } from "@/features/modpacks/search"
import { instanceKeys } from "@/features/play/api/instancesApi"
import { STATIC_STALE_TIME_MS } from "@/shared/api/queryClient"
import { rpc } from "@/shared/api/rpc"

export interface ContentSearchParams {
	source: string
	projectType: string
	query: string | null
	gameVersion: string | null
	loader: string | null
	sort: string | null
	page: number
	pageSize: number
}

export interface InstallContentFileInput {
	instanceId: string
	projectType: string
	downloadUrl: string
	filename: string
	mode: "create" | "replace"
}

export interface InstallModpackInstanceInput {
	name: string
	source: string
	downloadUrl: string
	filename: string
}

export const contentInstallKeys = {
	file: (instanceId: string, filename: string) => {
		return ["content-file-install", instanceId, filename] as const
	},
	pack: (name: string) => {
		return ["modpack-install", name.trim().toLowerCase()] as const
	},
}

const normalizeProjectId = (source: string, projectId: string): string => {
	const prefixed = resolveLegacyContentId(projectId)
	if (prefixed && prefixed.source === source) {
		return prefixed.projectId
	}
	return projectId
}

export const contentKeys = {
	all: ["content"] as const,
	search: (params: ContentSearchParams) => {
		return [...contentKeys.all, "search", params] as const
	},
	details: (source: string, projectId: string) => {
		const normalizedId = normalizeProjectId(source, projectId)
		return [...contentKeys.all, "details", source, normalizedId] as const
	},
}

export const contentSearchQueryOptions = (params: ContentSearchParams) => {
	return queryOptions({
		queryKey: contentKeys.search(params),
		queryFn: () => {
			return rpc.content.search_content(
				params.source,
				params.projectType,
				params.query,
				params.gameVersion,
				params.loader,
				params.sort,
				params.page,
				params.pageSize,
			)
		},
		staleTime: STATIC_STALE_TIME_MS,
		placeholderData: keepPreviousData,
	})
}

export const contentDetailsQueryOptions = (source: string, projectId: string) => {
	const normalizedId = normalizeProjectId(source, projectId)
	return queryOptions({
		queryKey: contentKeys.details(source, normalizedId),
		queryFn: () => {
			return rpc.content.get_content_details(source, normalizedId)
		},
		enabled: source.length > 0 && normalizedId.length > 0,
		staleTime: STATIC_STALE_TIME_MS,
	})
}

export const useContentSearch = (search: ModpacksRouteSearch) => {
	const params = buildContentSearchParams(search)
	return useQuery(contentSearchQueryOptions(params))
}

export const useContentDetails = (source: string, projectId: string) => {
	return useQuery(contentDetailsQueryOptions(source, projectId))
}

export const useInstallContentFile = (instanceId: string, filename: string) => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationKey: contentInstallKeys.file(instanceId, filename),
		mutationFn: (input: InstallContentFileInput) => {
			if (input.mode === "create") {
				return rpc.content.install_new_content_file(
					input.instanceId,
					input.projectType,
					input.downloadUrl,
					input.filename,
				)
			}
			return rpc.content.install_content_file(
				input.instanceId,
				input.projectType,
				input.downloadUrl,
				input.filename,
			)
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: instanceContentKeys.all })
		},
	})
}

export const useInstallModpackInstance = (name: string) => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationKey: contentInstallKeys.pack(name),
		mutationFn: (input: InstallModpackInstanceInput) => {
			return rpc.content.install_modpack_instance(
				input.name,
				input.source,
				input.downloadUrl,
				input.filename,
			)
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: instanceKeys.list() })
		},
	})
}

export const useInstallLocalModpackInstance = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: (input: { name: string; archivePath: string }) => {
			return rpc.content.install_local_modpack_instance(input.name, input.archivePath)
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: instanceKeys.list() })
		},
	})
}
