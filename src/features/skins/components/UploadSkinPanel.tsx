import { AlertCircle, FileImage, Info, Loader2, Upload, X } from "lucide-react"
import { useCallback, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import {
	useHasElyWebCredentials,
	useUploadElySkin,
	useUploadMicrosoftSkin,
} from "@/features/skins/api/skinsApi"
import ElyPasswordDialog from "@/features/skins/components/ElyPasswordDialog"
import {
	accountSupportsModelSelection,
	canAccountApplySkins,
	type SkinArmModel,
} from "@/features/skins/skinsModel"
import { type SkinValidationError, validateSkinPngBytes } from "@/features/skins/skinValidation"
import { extractApiError, getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

export interface UploadedSkinPreview {
	fileName: string
	dataUrl: string
	width: number
	height: number
}

interface UploadSkinPanelProps {
	armModel: SkinArmModel
	uploadedPreview: UploadedSkinPreview | null
	onPreviewChange: (preview: UploadedSkinPreview | null) => void
	onUploadedSuccess: () => void
}

import { formatNumber } from "@/shared/i18n/formatters"
import { i18n } from "@/shared/i18n/i18n"
import { useAppLocale } from "@/shared/i18n/locale"

const readFileAsDataUrl = (file: File): Promise<string> => {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => {
			if (typeof reader.result === "string") {
				resolve(reader.result)
				return
			}
			reject(new Error(i18n.t("errors.skinUpload.readFailed")))
		}
		reader.onerror = () => {
			reject(new Error(i18n.t("errors.skinUpload.readFailed")))
		}
		reader.readAsDataURL(file)
	})
}

const UploadSkinPanel = ({
	armModel,
	uploadedPreview,
	onPreviewChange,
	onUploadedSuccess,
}: UploadSkinPanelProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const { activeAccount } = useActiveAccount()
	const { data: hasElyCredentials } = useHasElyWebCredentials(
		activeAccount?.type === "Ely.by" ? activeAccount.id : "",
	)
	const uploadMicrosoftMutation = useUploadMicrosoftSkin()
	const uploadElyMutation = useUploadElySkin()

	const fileInputRef = useRef<HTMLInputElement | null>(null)

	const [isDragging, setIsDragging] = useState(false)
	const [validationError, setValidationError] = useState<string | null>(null)
	const [passwordDialogOpen, setPasswordDialogOpen] = useState(false)

	const isUploading = uploadMicrosoftMutation.isPending || uploadElyMutation.isPending

	const formatValidationError = useCallback(
		(error: SkinValidationError): string => {
			switch (error.kind) {
				case "invalidType":
					return t("skins.upload.validation.invalidType")
				case "tooLarge":
					return t("skins.upload.validation.tooLarge")
				case "invalidSignature":
					return t("skins.upload.validation.invalidSignature")
				case "invalidDimensions":
					return t("skins.upload.validation.invalidDimensions", {
						width: error.width,
						height: error.height,
					})
			}
		},
		[t],
	)

	const handleSelectedFile = useCallback(
		async (file: File) => {
			setValidationError(null)
			try {
				const buffer = await file.arrayBuffer()
				const bytes = new Uint8Array(buffer)
				const validation = validateSkinPngBytes(bytes, file.type)
				if (!validation.ok) {
					setValidationError(formatValidationError(validation.error))
					return
				}
				const dataUrl = await readFileAsDataUrl(file)
				onPreviewChange({
					fileName: file.name,
					dataUrl,
					width: validation.width,
					height: validation.height,
				})
			} catch (err) {
				setValidationError(getApiErrorMessage(err, t("skins.upload.error")))
			}
		},
		[formatValidationError, onPreviewChange, t],
	)

	const executeElyUpload = useCallback(
		async (password: string | null) => {
			if (!activeAccount || !uploadedPreview) {
				return
			}
			try {
				await uploadElyMutation.mutateAsync({
					accountId: activeAccount.id,
					imageBase64: uploadedPreview.dataUrl,
					password,
				})
				setPasswordDialogOpen(false)
				toast.success(t("skins.upload.success"))
				onPreviewChange(null)
				onUploadedSuccess()
			} catch (err) {
				const apiError = extractApiError(err)
				if (apiError?.kind === "unauthorized") {
					setPasswordDialogOpen(true)
					return
				}
				toast.error(t("skins.upload.error"), {
					description: getApiErrorMessage(err, t("skins.upload.error")),
				})
			}
		},
		[activeAccount, onPreviewChange, onUploadedSuccess, t, uploadElyMutation, uploadedPreview],
	)

	const handleUploadClick = async () => {
		if (!activeAccount || !uploadedPreview || !canAccountApplySkins(activeAccount)) {
			return
		}
		if (activeAccount.type === "Microsoft") {
			try {
				await uploadMicrosoftMutation.mutateAsync({
					accountId: activeAccount.id,
					imageBase64: uploadedPreview.dataUrl,
					isSlim: armModel === "slim",
				})
				toast.success(t("skins.upload.success"))
				onPreviewChange(null)
				onUploadedSuccess()
			} catch (err) {
				toast.error(t("skins.upload.error"), {
					description: getApiErrorMessage(err, t("skins.upload.error")),
				})
			}
			return
		}
		if (activeAccount.type === "Ely.by") {
			if (hasElyCredentials === false) {
				setPasswordDialogOpen(true)
				return
			}
			void executeElyUpload(null)
		}
	}

	const canUpload = uploadedPreview !== null && canAccountApplySkins(activeAccount) && !isUploading

	return (
		<div className="flex flex-col gap-4 rounded-2xl border border-border bg-card/65 p-5">
			<div className="space-y-1">
				<h2 className="text-sm font-semibold text-foreground">{t("skins.upload.title")}</h2>
				<p className="text-xs text-muted-foreground">{t("skins.upload.description")}</p>
			</div>

			<input
				ref={fileInputRef}
				type="file"
				accept="image/png"
				className="hidden"
				onChange={(event) => {
					const file = event.target.files?.[0]
					if (file) {
						void handleSelectedFile(file)
					}
					event.target.value = ""
				}}
			/>

			<div
				onDragOver={(event) => {
					event.preventDefault()
					setIsDragging(true)
				}}
				onDragLeave={() => {
					setIsDragging(false)
				}}
				onDrop={(event) => {
					event.preventDefault()
					setIsDragging(false)
					const file = event.dataTransfer.files[0]
					if (file) {
						void handleSelectedFile(file)
					}
				}}
				className={cn(
					"flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors",
					isDragging
						? "border-primary bg-primary/8"
						: "border-border bg-foreground/2 hover:border-foreground/25",
				)}
			>
				<div className="flex size-11 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
					<FileImage className="size-5" />
				</div>
				<div className="space-y-1">
					<p className="text-xs font-semibold text-foreground">{t("skins.upload.dropTitle")}</p>
					<p className="text-[11px] text-muted-foreground">{t("skins.upload.dropSubtitle")}</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={() => {
						fileInputRef.current?.click()
					}}
					className="cursor-pointer rounded-xl text-xs"
				>
					<Upload className="size-3.5 shrink-0" />
					<span>{t("skins.upload.chooseFile")}</span>
				</Button>
			</div>

			{validationError ? (
				<div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/8 p-3 text-xs text-destructive">
					<AlertCircle className="mt-0.5 size-4 shrink-0" />
					<span>{validationError}</span>
				</div>
			) : null}

			{uploadedPreview ? (
				<div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-foreground/4 px-3.5 py-2.5">
					<div className="min-w-0 flex-1">
						<p className="truncate text-xs font-semibold text-foreground">
							{uploadedPreview.fileName}
						</p>
						<p className="font-mono text-[11px] text-muted-foreground">
							{t("skins.dimensionsPng", {
								width: formatNumber(uploadedPreview.width, locale),
								height: formatNumber(uploadedPreview.height, locale),
							})}
						</p>
					</div>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={() => {
							onPreviewChange(null)
							setValidationError(null)
						}}
						className="cursor-pointer rounded-lg text-xs text-muted-foreground hover:text-foreground"
					>
						<X className="size-3.5 shrink-0" />
						<span>{t("skins.upload.clearFile")}</span>
					</Button>
				</div>
			) : null}

			{!activeAccount ? (
				<div className="flex items-start gap-2 rounded-xl border border-border bg-foreground/3 p-3 text-xs text-muted-foreground">
					<Info className="mt-0.5 size-4 shrink-0 text-primary" />
					<span>{t("skins.apply.noAccount")}</span>
				</div>
			) : null}

			{activeAccount && !canAccountApplySkins(activeAccount) ? (
				<div className="flex items-start gap-2 rounded-xl border border-border bg-foreground/3 p-3 text-xs text-muted-foreground">
					<Info className="mt-0.5 size-4 shrink-0 text-amber-400" />
					<span>{t("skins.apply.offlineUnsupported")}</span>
				</div>
			) : null}

			{activeAccount && !accountSupportsModelSelection(activeAccount) ? (
				<p className="text-[11px] text-muted-foreground">{t("skins.apply.elyModelHint")}</p>
			) : null}

			<div className="flex justify-end">
				<Button
					type="button"
					size="sm"
					disabled={!canUpload}
					onClick={() => {
						void handleUploadClick()
					}}
					className="cursor-pointer rounded-xl px-4 text-xs font-semibold"
				>
					{isUploading ? (
						<Loader2 className="size-3.5 shrink-0 animate-spin" />
					) : (
						<Upload className="size-3.5 shrink-0" />
					)}
					<span>{isUploading ? t("skins.upload.uploading") : t("skins.upload.submit")}</span>
				</Button>
			</div>

			{activeAccount ? (
				<ElyPasswordDialog
					open={passwordDialogOpen}
					username={activeAccount.username}
					isSubmitting={isUploading}
					onOpenChange={setPasswordDialogOpen}
					onSubmit={(password) => {
						void executeElyUpload(password)
					}}
				/>
			) : null}
		</div>
	)
}

export default UploadSkinPanel
