import { useRouter, useRouterState, type ErrorComponentProps } from "@tanstack/react-router"
import { useCallback } from "react"
import ErrorFallbackCard from "@/shared/components/errors/ErrorFallbackCard"

const ErrorFallbackView = ({ error, reset }: ErrorComponentProps) => {
	const router = useRouter()
	const pathname = useRouterState({
		select: (state) => {
			return state.location.pathname
		},
	})

	const handleRetry = useCallback(() => {
		reset()
		void router.invalidate()
	}, [reset, router])

	const handleGoHome = useCallback(() => {
		reset()
		void router.navigate({ to: "/" })
	}, [reset, router])

	const canNavigateHome = pathname !== "/"

	return (
		<div className="flex w-full flex-1 flex-col justify-center py-2 md:py-4">
			<div className="my-auto flex w-full justify-center">
				<ErrorFallbackCard
					error={error}
					scope="route"
					routePath={pathname}
					onRetry={handleRetry}
					onGoHome={canNavigateHome ? handleGoHome : undefined}
				/>
			</div>
		</div>
	)
}

export default ErrorFallbackView
