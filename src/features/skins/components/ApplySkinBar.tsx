import { Check, Info, Loader2 } from "lucide-react"
import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import {
	useApplyElySkin,
	useApplyMicrosoftSkin,
	useHasElyWebCredentials,
	useUploadElySkin,
	useUploadMicrosoftSkin,
} from "@/features/skins/api/skinsApi"
import ElyPasswordDialog from "@/features/skins/components/ElyPasswordDialog"
import {
	accountSupportsModelSelection,
	canAccountApplySkins,
	type SkinArmModel,
	type SkinDisplayItem,
} from "@/features/skins/skinsModel"
import { extractApiError, getApiErrorMessage } from "@/shared/api/apiError"
import { rpc } from "@/shared/api/rpc"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface ApplySkinBarProps {
	skin: SkinDisplayItem | null
	armModel: SkinArmModel
}

const ApplySkinBar = ({ skin, armModel }: ApplySkinBarProps) => {
	const { t } = useTranslation()
	const { activeAccount } = useActiveAccount()
	const { data: hasElyCredentials } = useHasElyWebCredentials(
		activeAccount?.type === "Ely.by" ? activeAccount.id : "",
	)
	const applyMicrosoftMutation = useApplyMicrosoftSkin()
	const uploadMicrosoftMutation = useUploadMicrosoftSkin()
	const applyElyMutation = useApplyElySkin()
	const uploadElyMutation = useUploadElySkin()

	const [passwordDialogOpen, setPasswordDialogOpen] = useState(false)

	const isBusy =
		applyMicrosoftMutation.isPending ||
		uploadMicrosoftMutation.isPending ||
		applyElyMutation.isPending ||
		uploadElyMutation.isPending

	const executeElyApply = useCallback(
		async (password: string | null) => {
			if (!activeAccount || !skin) {
				return
			}
			try {
				if (skin.elySkinId !== null) {
					await applyElyMutation.mutateAsync({
						accountId: activeAccount.id,
						skinId: skin.elySkinId,
						password,
					})
				} else {
					const dataUrl = skin.skinUrl.startsWith("data:")
						? skin.skinUrl
						: await rpc.skins.get_skin_data_url(skin.skinUrl)
					await uploadElyMutation.mutateAsync({
						accountId: activeAccount.id,
						imageBase64: dataUrl,
						password,
					})
				}
				setPasswordDialogOpen(false)
				toast.success(t("skins.apply.success", { username: activeAccount.username }))
			} catch (err) {
				const apiError = extractApiError(err)
				if (apiError?.kind === "unauthorized") {
					setPasswordDialogOpen(true)
					return
				}
				toast.error(t("skins.apply.error"), {
					description: getApiErrorMessage(err, t("skins.apply.error")),
				})
			}
		},
		[activeAccount, applyElyMutation, skin, t, uploadElyMutation],
	)

	const executeMicrosoftApply = useCallback(async () => {
		if (!activeAccount || !skin) {
			return
		}
		const isSlim = armModel === "slim"
		try {
			if (skin.skinUrl.startsWith("data:")) {
				await uploadMicrosoftMutation.mutateAsync({
					accountId: activeAccount.id,
					imageBase64: skin.skinUrl,
					isSlim,
				})
			} else {
				try {
					await applyMicrosoftMutation.mutateAsync({
						accountId: activeAccount.id,
						skinUrl: skin.skinUrl,
						isSlim,
					})
				} catch {
					const dataUrl = await rpc.skins.get_skin_data_url(skin.skinUrl)
					await uploadMicrosoftMutation.mutateAsync({
						accountId: activeAccount.id,
						imageBase64: dataUrl,
						isSlim,
					})
				}
			}
			toast.success(t("skins.apply.success", { username: activeAccount.username }))
		} catch (err) {
			toast.error(t("skins.apply.error"), {
				description: getApiErrorMessage(err, t("skins.apply.error")),
			})
		}
	}, [activeAccount, applyMicrosoftMutation, armModel, skin, t, uploadMicrosoftMutation])

	const handleApplyClick = () => {
		if (!activeAccount || !skin || !canAccountApplySkins(activeAccount)) {
			return
		}
		if (activeAccount.type === "Microsoft") {
			void executeMicrosoftApply()
			return
		}
		if (activeAccount.type === "Ely.by") {
			if (hasElyCredentials === false) {
				setPasswordDialogOpen(true)
				return
			}
			void executeElyApply(null)
		}
	}

	if (!activeAccount) {
		return (
			<div className="flex items-start gap-2 rounded-2xl border border-border bg-card/65 p-3.5 text-xs text-muted-foreground">
				<Info className="mt-0.5 size-4 shrink-0 text-primary" />
				<span>{t("skins.apply.noAccount")}</span>
			</div>
		)
	}

	if (!canAccountApplySkins(activeAccount)) {
		return (
			<div className="flex items-start gap-2 rounded-2xl border border-border bg-card/65 p-3.5 text-xs text-muted-foreground">
				<Info className="mt-0.5 size-4 shrink-0 text-amber-400" />
				<span>{t("skins.apply.offlineUnsupported")}</span>
			</div>
		)
	}

	return (
		<>
			<div className="flex flex-col gap-2 rounded-2xl border border-border bg-card/65 p-3.5">
				<Button
					type="button"
					size="sm"
					disabled={!skin || isBusy}
					onClick={handleApplyClick}
					className="w-full max-w-full min-w-0 cursor-pointer overflow-hidden rounded-xl text-xs font-semibold"
				>
					{isBusy ? (
						<Loader2 className="size-3.5 shrink-0 animate-spin" />
					) : (
						<Check className="size-3.5 shrink-0" />
					)}
					<span
						className="min-w-0 truncate"
						title={
							isBusy
								? t("skins.apply.applying")
								: t("skins.apply.button", { username: activeAccount.username })
						}
					>
						{isBusy
							? t("skins.apply.applying")
							: t("skins.apply.button", { username: activeAccount.username })}
					</span>
				</Button>

				{!accountSupportsModelSelection(activeAccount) ? (
					<p className="text-[11px] leading-relaxed text-muted-foreground">
						{t("skins.apply.elyModelHint")}
					</p>
				) : null}
			</div>

			<ElyPasswordDialog
				open={passwordDialogOpen}
				username={activeAccount.username}
				isSubmitting={isBusy}
				onOpenChange={setPasswordDialogOpen}
				onSubmit={(password) => {
					void executeElyApply(password)
				}}
			/>
		</>
	)
}

export default ApplySkinBar
