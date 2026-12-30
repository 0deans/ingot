import { QueryClient, queryOptions } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"
import { prefetchQuery } from "@/shared/api/queryClient"

describe("prefetchQuery", () => {
	it("populates the query cache when queryFn resolves", async () => {
		const client = new QueryClient({
			defaultOptions: {
				queries: { retry: false },
			},
		})
		const options = queryOptions({
			queryKey: ["prefetch-test", "ok"] as const,
			queryFn: async () => {
				return ["alpha", "beta"]
			},
		})

		prefetchQuery(client, options)

		await vi.waitFor(() => {
			expect(client.getQueryData(options.queryKey)).toEqual(["alpha", "beta"])
		})
	})

	it("swallows rejections without unhandled errors", async () => {
		const client = new QueryClient({
			defaultOptions: {
				queries: { retry: false },
			},
		})
		const onUnhandledRejection = vi.fn()
		process.on("unhandledRejection", onUnhandledRejection)

		try {
			const options = queryOptions({
				queryKey: ["prefetch-test", "err"] as const,
				queryFn: async () => {
					throw new Error("boom")
				},
			})

			prefetchQuery(client, options)

			await vi.waitFor(() => {
				expect(client.getQueryState(options.queryKey)?.status).toBe("error")
			})
			expect(onUnhandledRejection).not.toHaveBeenCalled()
		} finally {
			process.off("unhandledRejection", onUnhandledRejection)
		}
	})
})
