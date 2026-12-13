import { useEffect, useState } from "react"

const getDocumentVisible = (): boolean => {
	if (typeof document === "undefined") {
		return true
	}
	return document.visibilityState !== "hidden"
}

export const useDocumentActive = (): boolean => {
	const [active, setActive] = useState<boolean>(getDocumentVisible)

	useEffect(() => {
		if (typeof document === "undefined") {
			return
		}

		const handleVisibilityChange = () => {
			setActive(getDocumentVisible())
		}
		const handlePageHide = () => {
			setActive(false)
		}
		const handlePageShow = () => {
			setActive(getDocumentVisible())
		}

		document.addEventListener("visibilitychange", handleVisibilityChange)
		window.addEventListener("pagehide", handlePageHide)
		window.addEventListener("pageshow", handlePageShow)

		return () => {
			document.removeEventListener("visibilitychange", handleVisibilityChange)
			window.removeEventListener("pagehide", handlePageHide)
			window.removeEventListener("pageshow", handlePageShow)
		}
	}, [])

	return active
}
