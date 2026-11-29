import { createContext, type ReactNode, useContext } from "react"
import type { InstanceConfig } from "@/bindings"

export interface InstanceCardActions {
	onLaunch: (
		instance: InstanceConfig,
		quickPlay?: { server: string | null; world: string | null } | null,
	) => void
	onDelete: (instance: InstanceConfig) => void
}

interface InstanceCardActionsProviderProps {
	actions: InstanceCardActions
	children: ReactNode
}

const InstanceCardActionsContext = createContext<InstanceCardActions | null>(null)

export const InstanceCardActionsProvider = ({
	actions,
	children,
}: InstanceCardActionsProviderProps) => {
	return (
		<InstanceCardActionsContext.Provider value={actions}>
			{children}
		</InstanceCardActionsContext.Provider>
	)
}

export const useInstanceCardActions = (): InstanceCardActions => {
	const actions = useContext(InstanceCardActionsContext)
	if (!actions) {
		throw new Error("useInstanceCardActions must be used within InstanceCardActionsProvider")
	}
	return actions
}
