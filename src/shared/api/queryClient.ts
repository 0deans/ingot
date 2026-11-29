import {
	type DefaultError,
	QueryClient,
	type QueryExecuteOptions,
	type QueryKey,
} from "@tanstack/react-query"

export const DEFAULT_STALE_TIME_MS = 30_000
export const STATIC_STALE_TIME_MS = 5 * 60_000

const ignorePrefetchError = () => {}

export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			retry: false,
			refetchOnWindowFocus: false,
			staleTime: DEFAULT_STALE_TIME_MS,
		},
		mutations: {
			retry: false,
		},
	},
})

export const prefetchQuery = <
	TQueryFnData,
	TError = DefaultError,
	TData = TQueryFnData,
	TQueryData = TQueryFnData,
	TQueryKey extends QueryKey = QueryKey,
	TPageParam = never,
>(
	client: QueryClient,
	options: QueryExecuteOptions<TQueryFnData, TError, TData, TQueryData, TQueryKey, TPageParam>,
): void => {
	// Route loaders and hover intents warm the cache opportunistically; errors surface in subscribed queries.
	void client.query(options).catch(ignorePrefetchError)
}
