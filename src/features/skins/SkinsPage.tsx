import { useNavigate, useSearch } from "@tanstack/react-router"
import { useCallback, useState } from "react"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import ApplySkinBar from "@/features/skins/components/ApplySkinBar"
import SkinsCatalogSection from "@/features/skins/components/SkinsCatalogSection"
import SkinsToolbar from "@/features/skins/components/SkinsToolbar"
import SkinViewer3D from "@/features/skins/components/SkinViewer3D"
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

const SkinsPage = () => {
	const navigate = useNavigate({ from: "/skins" })
	const search = useSearch({ from: "/skins" })
	const { activeAccount } = useActiveAccount()

	const [selectedSkin, setSelectedSkin] = useState<SkinDisplayItem | null>(null)
	const [uploadedPreview, setUploadedPreview] = useState<UploadedSkinPreview | null>(null)
	const [armModel, setArmModel] = useState<SkinArmModel>("classic")

	const tab: SkinsTab = search.tab ?? "catalog"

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
		<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 pb-6">
			<SkinsToolbar />

			<div className="flex flex-col-reverse gap-5 lg:flex-row lg:items-start">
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

				<aside className="flex w-full shrink-0 flex-col gap-3 lg:sticky lg:top-4 lg:w-80 xl:w-88">
					<SkinViewer3D
						skinUrl={previewSkinUrl}
						skinTitle={previewTitle}
						armModel={armModel}
						allowModelToggle={allowModelToggle}
						downloadUsername={activeAccount?.username ?? "skin"}
						onArmModelChange={setArmModel}
					/>

					<AnimatedCollapse show={tab !== "upload"}>
						<ApplySkinBar skin={selectedSkin} armModel={armModel} />
					</AnimatedCollapse>
				</aside>
			</div>
		</div>
	)
}

export default SkinsPage
