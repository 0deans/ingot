import { useNavigate, useSearch } from "@tanstack/react-router"
import { lazy, Suspense, useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import ApplySkinBar from "@/features/skins/components/ApplySkinBar"
import SkinsCatalogSection from "@/features/skins/components/SkinsCatalogSection"
import SkinsToolbar from "@/features/skins/components/SkinsToolbar"
import UploadSkinPanel, {
	type UploadedSkinPreview,
} from "@/features/skins/components/UploadSkinPanel"
import {
	accountSupportsModelSelection,
	type SkinArmModel,
	type SkinDisplayItem,
	type SkinsTab,
} from "@/features/skins/skinsModel"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { cn } from "@/shared/lib/utils"

const SkinViewer3D = lazy(() => {
	return import("@/features/skins/components/SkinViewer3D")
})

const SkinsPage = () => {
	const { t } = useTranslation()
	const navigate = useNavigate({ from: "/skins" })
	const tab: SkinsTab = useSearch({
		from: "/skins",
		select: (search) => {
			return search.tab ?? "catalog"
		},
	})
	const { activeAccount } = useActiveAccount()

	const [selectedSkin, setSelectedSkin] = useState<SkinDisplayItem | null>(null)
	const [uploadedPreview, setUploadedPreview] = useState<UploadedSkinPreview | null>(null)
	const [armModel, setArmModel] = useState<SkinArmModel>("classic")

	const handleSelectSkin = useCallback(
		(skin: SkinDisplayItem) => {
			setSelectedSkin(skin)
			setArmModel(skin.isSlim ? "slim" : "classic")
			void navigate({
				search: (prev) => {
					return { ...prev, skin: skin.key }
				},
				replace: true,
			})
		},
		[navigate],
	)

	const handleUploadedSuccess = useCallback(() => {
		void navigate({
			search: (prev) => {
				return { ...prev, tab: "my-skins", page: undefined }
			},
			replace: true,
		})
	}, [navigate])

	let previewSkinUrl: string | null = null
	let previewTitle = ""
	if (tab === "upload" && uploadedPreview) {
		previewSkinUrl = uploadedPreview.dataUrl
		previewTitle = uploadedPreview.fileName
	} else if (selectedSkin) {
		previewSkinUrl = selectedSkin.skinUrl
		previewTitle = selectedSkin.title
	} else if (activeAccount?.skinUrl) {
		previewSkinUrl = activeAccount.skinUrl
		previewTitle = activeAccount.username
	}

	const allowModelToggle = accountSupportsModelSelection(activeAccount)

	return (
		<div className="@container/skins mx-auto flex w-full max-w-6xl flex-col gap-5 pb-6">
			<SkinsToolbar />

			<div
				className={cn(
					"flex gap-5 @[40rem]/skins:flex-row @[40rem]/skins:items-start",
					tab === "upload" ? "flex-col-reverse" : "flex-col",
				)}
			>
				<div className="min-w-0 flex-1">
					<ContentStateTransition stateKey={tab === "upload" ? "skins-upload" : "skins-browse"}>
						{tab === "upload" ? (
							<UploadSkinPanel
								armModel={armModel}
								uploadedPreview={uploadedPreview}
								onPreviewChange={setUploadedPreview}
								onUploadedSuccess={handleUploadedSuccess}
							/>
						) : (
							<SkinsCatalogSection
								selectedSkinKey={selectedSkin?.key ?? null}
								onSelectSkin={handleSelectSkin}
							/>
						)}
					</ContentStateTransition>
				</div>

				<aside className="flex w-full shrink-0 flex-col gap-3 @[40rem]/skins:sticky @[40rem]/skins:top-4 @[40rem]/skins:w-72 @4xl/skins:w-80 @6xl/skins:w-88">
					<Suspense
						fallback={
							<div className="h-96 w-full animate-pulse rounded-2xl border border-border bg-card/60" />
						}
					>
						<SkinViewer3D
							skinUrl={previewSkinUrl}
							skinTitle={previewTitle}
							armModel={armModel}
							allowModelToggle={allowModelToggle}
							downloadUsername={activeAccount?.username ?? t("skins.defaultFilename")}
							onArmModelChange={setArmModel}
						/>
					</Suspense>

					<AnimatedCollapse show={tab !== "upload"}>
						<ApplySkinBar skin={selectedSkin} armModel={armModel} />
					</AnimatedCollapse>
				</aside>
			</div>
		</div>
	)
}

export default SkinsPage
