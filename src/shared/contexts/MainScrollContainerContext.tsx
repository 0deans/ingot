import { createContext, useContext } from "react"

const MainScrollContainerContext = createContext<HTMLElement | null>(null)

export const MainScrollContainerProvider = MainScrollContainerContext.Provider

export const useMainScrollContainer = (): HTMLElement | null => {
	return useContext(MainScrollContainerContext)
}
