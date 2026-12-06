import { useEffect, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import SearchInput from "@/shared/ui/search-input"

interface AddonSearchControlsProps {
	onSearch: (query: string) => void
	children: ReactNode
}

const AddonSearchControls = ({ onSearch, children }: AddonSearchControlsProps) => {
	const { t } = useTranslation()
	const [draft, setDraft] = useState("")
	const searchLabel = t("servers.addons.search", { defaultValue: "Search add-ons" })
	const query = draft.trim()

	useEffect(() => {
		if (!query) {
			onSearch("")
			return
		}

		const timeout = window.setTimeout(() => {
			onSearch(query)
		}, 250)
		return () => {
			window.clearTimeout(timeout)
		}
	}, [onSearch, query])

	return (
		<div className="min-w-0 rounded-xl border border-border bg-card/65">
			<div role="search" className="p-3">
				<SearchInput
					value={draft}
					onChange={setDraft}
					placeholder={searchLabel}
					className="[&_input]:min-h-11 pointer-fine:[&_input]:min-h-0"
				/>
			</div>
			<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-b-xl border-t border-border bg-background/30 px-3 py-2">
				{children}
			</div>
		</div>
	)
}

export default AddonSearchControls
