import { Calendar, Check, Clock, HardDrive, Hash, Languages, Monitor } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import LanguageOptionCard from "@/features/settings/components/LanguageOptionCard"
import {
	APP_LANGUAGES,
	LANGUAGE_NAME_KEYS,
	detectSystemLocale,
	filterLanguages,
	findLanguageMeta,
	formatLocalePreview,
	resolveEffectiveLocale,
	type LauncherLanguagePreference,
} from "@/shared/i18n/languages"
import { cn } from "@/shared/lib/utils"
import { useLauncherPrefsStore } from "@/shared/stores/useLauncherPrefsStore"
import SearchInput from "@/shared/ui/search-input"
import { toast } from "@/shared/ui/sonner"

const LanguageSettingsPage = () => {
	const { t } = useTranslation()
	const { language, setLanguage } = useLauncherPrefsStore(
		useShallow((s) => {
			return {
				language: s.language,
				setLanguage: s.setLanguage,
			}
		}),
	)

	const [searchQuery, setSearchQuery] = useState("")

	const systemLocale = useMemo(() => {
		return detectSystemLocale()
	}, [])
	const systemLanguageMeta = useMemo(() => {
		return findLanguageMeta(systemLocale)
	}, [systemLocale])
	const effectiveLocale = useMemo(() => {
		return resolveEffectiveLocale(language, systemLocale)
	}, [language, systemLocale])
	const filteredLanguages = useMemo(() => {
		return filterLanguages(searchQuery, (code) => {
			return t(LANGUAGE_NAME_KEYS[code])
		})
	}, [searchQuery, t])
	const formatPreview = useMemo(() => {
		return formatLocalePreview(effectiveLocale)
	}, [effectiveLocale])
	const previewItems = useMemo(() => {
		return [
			{
				id: "date",
				label: t("settings.language.previewDate"),
				value: formatPreview.dateSample,
				icon: Calendar,
			},
			{
				id: "time",
				label: t("settings.language.previewTime"),
				value: formatPreview.timeSample,
				icon: Clock,
			},
			{
				id: "size",
				label: t("settings.language.previewFileSize"),
				value: formatPreview.sizeSample,
				icon: HardDrive,
			},
			{
				id: "number",
				label: t("settings.language.previewDownloads"),
				value: formatPreview.numberSample,
				icon: Hash,
			},
		]
	}, [formatPreview, t])

	const isSystemSelected = language === "system"
	const systemTranslatedName = t(LANGUAGE_NAME_KEYS[systemLanguageMeta.code])
	const systemLocaleLabel =
		systemLanguageMeta.nativeName === systemTranslatedName
			? systemLanguageMeta.nativeName
			: t("common.parenthesized", {
					label: systemLanguageMeta.nativeName,
					detail: systemTranslatedName,
				})

	const handleSelectLanguage = (nextPreference: LauncherLanguagePreference) => {
		setLanguage(nextPreference)
		if (nextPreference === "system") {
			toast.info(
				t("settings.language.savedToastSystem", { language: systemLanguageMeta.nativeName }),
				{
					description: t("settings.language.savedToastDescription"),
				},
			)
			return
		}
		const meta = findLanguageMeta(nextPreference)
		toast.info(t("settings.language.savedToastCustom", { language: meta.nativeName }), {
			description: t("settings.language.savedToastDescription"),
		})
	}

	return (
		<div className="flex flex-col gap-5">
			<section className="flex flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4 backdrop-blur-md">
				<div className="flex items-center gap-2">
					<Languages className="size-4 text-primary" />
					<h2 className="text-[13.5px] font-semibold text-foreground">
						{t("settings.language.title")}
					</h2>
				</div>

				<p className="text-[11.5px] leading-relaxed text-muted-foreground">
					{t("settings.language.description")}
				</p>

				<button
					type="button"
					aria-pressed={isSystemSelected}
					onClick={() => {
						handleSelectLanguage("system")
					}}
					className={cn(
						"grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-xl border p-3 text-left transition-colors sm:gap-y-0.5",
						isSystemSelected
							? "border-primary/45 bg-primary/12 ring-1 ring-primary/25"
							: "border-border bg-foreground/3 hover:border-foreground/20 hover:bg-foreground/6",
					)}
				>
					<div
						className={cn(
							"flex size-8 shrink-0 items-center justify-center rounded-xl border sm:row-span-2 sm:size-9",
							isSystemSelected
								? "border-primary/35 bg-primary/18 text-primary"
								: "border-border bg-foreground/5 text-muted-foreground",
						)}
					>
						<Monitor className="size-4" />
					</div>

					<span className="min-w-0 truncate text-[13px] font-semibold text-foreground">
						{t("settings.language.followSystem")}
					</span>

					{isSystemSelected ? (
						<Check className="size-4 shrink-0 text-primary sm:row-span-2" />
					) : (
						<span aria-hidden="true" className="sm:row-span-2" />
					)}

					<p className="col-span-3 text-[11px] leading-relaxed wrap-break-word text-muted-foreground sm:col-span-1 sm:col-start-2">
						{t("settings.language.detectedOsLocale", { language: systemLocaleLabel })}
					</p>
				</button>

				<div className="flex flex-col gap-2.5 rounded-xl border border-border bg-foreground/3 p-3">
					<div className="flex items-center justify-between gap-2">
						<span
							title={t("settings.language.formatPreviewTitle")}
							className="min-w-0 truncate text-[11px] font-medium text-muted-foreground"
						>
							{t("settings.language.formatPreviewTitle")}
						</span>
						<span className="shrink-0 rounded-md border border-border bg-foreground/5 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-foreground/85 uppercase">
							{effectiveLocale}
						</span>
					</div>

					<div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-2 sm:grid-cols-4">
						{previewItems.map((item) => {
							const PreviewIcon = item.icon
							return (
								<div
									key={item.id}
									className="flex min-w-0 flex-col gap-1 rounded-lg border border-border/70 bg-background/55 px-2.5 py-2"
								>
									<div className="flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
										<PreviewIcon className="size-3 shrink-0 text-primary" />
										<span className="truncate">{item.label}</span>
									</div>
									<span
										title={item.value}
										className="truncate text-[11.5px] font-medium text-foreground tabular-nums"
									>
										{item.value}
									</span>
								</div>
							)
						})}
					</div>
				</div>

				<SearchInput
					value={searchQuery}
					onChange={setSearchQuery}
					placeholder={t("settings.language.searchPlaceholder", {
						count: APP_LANGUAGES.length,
					})}
					ariaLabel={t("settings.language.searchAriaLabel")}
					clearLabel={t("settings.language.clearSearchAriaLabel")}
					className="flex-initial sm:max-w-xs"
				/>

				{filteredLanguages.length > 0 ? (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
						{filteredLanguages.map((item) => {
							return (
								<LanguageOptionCard
									key={item.code}
									language={item}
									isSelected={language === item.code}
									isSystemDetected={item.code === systemLocale}
									onSelect={handleSelectLanguage}
								/>
							)
						})}
					</div>
				) : (
					<div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-foreground/2 px-4 py-8 text-center">
						<p className="text-xs font-medium text-foreground">
							{t("settings.language.noMatches", { query: searchQuery.trim() })}
						</p>
						<button
							type="button"
							onClick={() => {
								setSearchQuery("")
							}}
							className="cursor-pointer rounded-lg border border-border bg-foreground/5 px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-foreground/10"
						>
							{t("common.clearSearch")}
						</button>
					</div>
				)}
			</section>
		</div>
	)
}

export default LanguageSettingsPage
