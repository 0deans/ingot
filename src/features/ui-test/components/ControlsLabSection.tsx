import { Search } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/shared/ui/input-group"
import { PasswordInput } from "@/shared/ui/password-input"
import SearchInput from "@/shared/ui/search-input"
import SearchableSelect from "@/shared/ui/searchable-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { Switch } from "@/shared/ui/switch"
import { Textarea } from "@/shared/ui/textarea"

const OPTIONS = [
	{ value: "alpha", label: "Alpha" },
	{ value: "beta", label: "Beta" },
	{ value: "gamma", label: "Gamma" },
]

const ControlsLabSection = () => {
	const { t } = useTranslation()

	const [value, setValue] = useState("alpha")
	const [searchableValue, setSearchableValue] = useState("alpha")
	const [query, setQuery] = useState("")
	const [enabled, setEnabled] = useState(false)

	const selectedOption = OPTIONS.find((option) => {
		return option.value === value
	})

	return (
		<section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4">
			<h2 className="text-[13.5px] font-semibold text-foreground">
				{t("uiLab.controlsHeading", { defaultValue: "Controls and form fields" })}
			</h2>
			<div className="flex flex-wrap items-center gap-2">
				<Button>{t("uiLab.buttonDefault", { defaultValue: "Default" })}</Button>
				<Button variant="secondary">
					{t("uiLab.buttonSecondary", { defaultValue: "Secondary" })}
				</Button>
				<Button variant="outline">{t("uiLab.buttonOutline", { defaultValue: "Outline" })}</Button>
				<Button variant="ghost">{t("uiLab.buttonGhost", { defaultValue: "Ghost" })}</Button>
				<Button variant="destructive">
					{t("uiLab.buttonDestructive", { defaultValue: "Destructive" })}
				</Button>
				<Button variant="link">{t("uiLab.buttonLink", { defaultValue: "Link" })}</Button>
				<Button disabled>{t("uiLab.disabled", { defaultValue: "Disabled" })}</Button>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Button size="xs">XS</Button>
				<Button size="sm">Small</Button>
				<Button>Default</Button>
				<Button size="lg">Large</Button>
				<Button size="icon" aria-label="Icon button">
					<Search />
				</Button>
			</div>
			<div className="grid min-w-0 grid-cols-1 gap-3 @2xl:grid-cols-2">
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					Input
					<Input placeholder="Enter a value" />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					Disabled input
					<Input value="Unavailable" disabled readOnly />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					Password
					<PasswordInput placeholder="Enter a password" />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					Invalid input
					<Input aria-invalid="true" defaultValue="Invalid value" />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					Input group
					<InputGroup>
						<InputGroupAddon>
							<Search className="size-4" />
						</InputGroupAddon>
						<InputGroupInput placeholder="Search" />
					</InputGroup>
				</label>
				<div className="flex min-w-0 flex-col gap-1.5 text-xs">
					<span>Search input</span>
					<SearchInput value={query} onChange={setQuery} placeholder="Search" />
				</div>
				<div className="flex min-w-0 flex-col gap-1.5 text-xs">
					<span id="lab-select-label">Select</span>
					<Select
						value={value}
						onValueChange={(next) => {
							if (next !== null) {
								setValue(next)
							}
						}}
					>
						<SelectTrigger aria-labelledby="lab-select-label" className="w-full">
							<SelectValue>{selectedOption?.label}</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{OPTIONS.map((option) => {
								return (
									<SelectItem key={option.value} value={option.value}>
										{option.label}
									</SelectItem>
								)
							})}
						</SelectContent>
					</Select>
				</div>
				<div className="flex min-w-0 flex-col gap-1.5 text-xs">
					<span id="lab-searchable-select-label">Searchable select</span>
					<SearchableSelect
						ariaLabelledBy="lab-searchable-select-label"
						value={searchableValue}
						options={OPTIONS}
						onValueChange={setSearchableValue}
					/>
				</div>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					Textarea
					<Textarea placeholder="Write a message" />
				</label>
				<div className="flex min-w-0 flex-col gap-3 text-xs">
					<span>Switch</span>
					<label className="flex items-center gap-2">
						<Switch checked={enabled} onCheckedChange={setEnabled} /> Enabled
					</label>
					<label className="flex items-center gap-2">
						<Switch disabled /> Disabled
					</label>
				</div>
			</div>
		</section>
	)
}

export default ControlsLabSection
