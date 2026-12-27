import { Search } from "lucide-react"
import { useMemo, useState } from "react"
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

const ControlsLabSection = () => {
	const { t } = useTranslation()

	const [value, setValue] = useState("alpha")
	const [searchableValue, setSearchableValue] = useState("alpha")
	const [query, setQuery] = useState("")
	const [enabled, setEnabled] = useState(false)

	const options = useMemo(() => {
		return [
			{ value: "alpha", label: t("uiLab.demoOptions.alpha") },
			{ value: "beta", label: t("uiLab.demoOptions.beta") },
			{ value: "gamma", label: t("uiLab.demoOptions.gamma") },
		]
	}, [t])

	const selectedOption = options.find((option) => {
		return option.value === value
	})

	return (
		<section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4">
			<h2 className="text-[13.5px] font-semibold text-foreground">{t("uiLab.controlsHeading")}</h2>
			<div className="flex flex-wrap items-center gap-2">
				<Button>{t("uiLab.buttonDefault")}</Button>
				<Button variant="secondary">{t("uiLab.buttonSecondary")}</Button>
				<Button variant="outline">{t("uiLab.buttonOutline")}</Button>
				<Button variant="ghost">{t("uiLab.buttonGhost")}</Button>
				<Button variant="destructive">{t("uiLab.buttonDestructive")}</Button>
				<Button variant="link">{t("uiLab.buttonLink")}</Button>
				<Button disabled>{t("uiLab.disabled")}</Button>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Button size="xs">{t("uiLab.controls.sizeXs")}</Button>
				<Button size="sm">{t("uiLab.controls.sizeSmall")}</Button>
				<Button>{t("uiLab.controls.sizeDefault")}</Button>
				<Button size="lg">{t("uiLab.controls.sizeLarge")}</Button>
				<Button size="icon" aria-label={t("uiLab.controls.iconButtonAria")}>
					<Search />
				</Button>
			</div>
			<div className="grid min-w-0 grid-cols-1 gap-3 @2xl:grid-cols-2">
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					{t("uiLab.controls.inputLabel")}
					<Input placeholder={t("uiLab.controls.inputPlaceholder")} />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					{t("uiLab.controls.disabledInputLabel")}
					<Input value={t("uiLab.controls.disabledInputValue")} disabled readOnly />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					{t("uiLab.controls.passwordLabel")}
					<PasswordInput placeholder={t("uiLab.controls.passwordPlaceholder")} />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					{t("uiLab.controls.invalidInputLabel")}
					<Input aria-invalid="true" defaultValue={t("uiLab.controls.invalidInputValue")} />
				</label>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					{t("uiLab.controls.inputGroupLabel")}
					<InputGroup>
						<InputGroupAddon>
							<Search className="size-4" />
						</InputGroupAddon>
						<InputGroupInput placeholder={t("uiLab.controls.searchPlaceholder")} />
					</InputGroup>
				</label>
				<div className="flex min-w-0 flex-col gap-1.5 text-xs">
					<span>{t("uiLab.controls.searchInputLabel")}</span>
					<SearchInput
						value={query}
						onChange={setQuery}
						placeholder={t("uiLab.controls.searchPlaceholder")}
					/>
				</div>
				<div className="flex min-w-0 flex-col gap-1.5 text-xs">
					<span id="lab-select-label">{t("uiLab.controls.selectLabel")}</span>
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
							{options.map((option) => {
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
					<span id="lab-searchable-select-label">{t("uiLab.controls.searchableSelectLabel")}</span>
					<SearchableSelect
						ariaLabelledBy="lab-searchable-select-label"
						value={searchableValue}
						options={options}
						onValueChange={setSearchableValue}
					/>
				</div>
				<label className="flex min-w-0 flex-col gap-1.5 text-xs">
					{t("uiLab.controls.textareaLabel")}
					<Textarea placeholder={t("uiLab.controls.textareaPlaceholder")} />
				</label>
				<div className="flex min-w-0 flex-col gap-3 text-xs">
					<span>{t("uiLab.controls.switchLabel")}</span>
					<label className="flex items-center gap-2">
						<Switch checked={enabled} onCheckedChange={setEnabled} />{" "}
						{t("uiLab.controls.switchEnabled")}
					</label>
					<label className="flex items-center gap-2">
						<Switch disabled /> {t("uiLab.controls.switchDisabled")}
					</label>
				</div>
			</div>
		</section>
	)
}

export default ControlsLabSection
