import { createRouter } from "@tanstack/react-router"
import { queryClient } from "@/shared/api/queryClient"
import ErrorFallbackView from "@/shared/components/errors/ErrorFallbackView"
import NotFoundView from "@/shared/components/errors/NotFoundView"
import { routeTree } from "./routeTree.gen"

export const router = createRouter({
	routeTree,
	context: { queryClient },
	scrollRestoration: false,
	defaultPreload: "intent",
	defaultPreloadDelay: 250,
	defaultPreloadStaleTime: 30_000,
	notFoundMode: "root",
	defaultNotFoundComponent: NotFoundView,
	defaultErrorComponent: ErrorFallbackView,
})

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router
	}
}
