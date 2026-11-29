import { Check, Loader2, ShieldCheck, Trash2 } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
	ACCOUNT_TYPE_LABEL_KEYS,
	getAccountInitials,
	type UiAccountProfile,
} from "@/features/accounts/accountModel"
import { useRemoveAccount, useSetActiveAccount } from "@/features/settings/api/accountsApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface AccountCardProps {
	account: UiAccountProfile
	isActive: boolean
}

const AccountCard = ({ account, isActive }: AccountCardProps) => {
	const { t } = useTranslation()
	const setActiveAccountMutation = useSetActiveAccount()
	const removeAccountMutation = useRemoveAccount()

	const [isConfirmingRemove, setIsConfirmingRemove] = useState(false)

	const isRemoving = removeAccountMutation.isPending
	const isSwitching = setActiveAccountMutation.isPending
	const isBusy = isRemoving || isSwitching

	const handleSelect = () => {
		if (isActive) {
			return
		}
		setActiveAccountMutation.mutate(account.id, {
			onError: (mutationError) => {
				toast.error(getApiErrorMessage(mutationError, t("accounts.auth.errorFallback")))
			},
		})
	}

	const handleConfirmRemove = () => {
		removeAccountMutation.mutate(account.id, {
			onSuccess: () => {
				setIsConfirmingRemove(false)
			},
			onError: (mutationError) => {
				toast.error(getApiErrorMessage(mutationError, t("accounts.auth.errorFallback")))
			},
		})
	}

	return (
		<div
			className={cn(
				"flex items-center gap-2 rounded-xl border p-2.5",
				isActive
					? "border-primary/45 bg-primary/12"
					: "border-border bg-foreground/3 hover:bg-foreground/6",
			)}
		>
			<button
				type="button"
				disabled={isBusy}
				onClick={handleSelect}
				className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left disabled:cursor-default disabled:opacity-60"
			>
				<div
					className={cn(
						"flex size-8 shrink-0 items-center justify-center rounded-lg bg-linear-to-br text-[11px] font-bold text-white",
						account.avatarBg,
					)}
				>
					{getAccountInitials(account.username)}
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-1">
						<span className="truncate text-[12.5px] font-medium text-foreground">
							{account.username}
						</span>
						{account.type === "Microsoft" ? (
							<ShieldCheck className="size-3 shrink-0 text-primary" />
						) : null}
					</div>
					<span className="block truncate text-[10.5px] text-muted-foreground">
						{t(ACCOUNT_TYPE_LABEL_KEYS[account.type])} · {account.uuid.slice(0, 8)}
					</span>
				</div>
				{isActive && !isConfirmingRemove ? (
					<Check className="size-3.5 shrink-0 text-primary" />
				) : null}
			</button>

			{isConfirmingRemove ? (
				<div className="flex shrink-0 items-center gap-1">
					<Button
						type="button"
						variant="destructive"
						size="sm"
						disabled={isRemoving}
						onClick={handleConfirmRemove}
						className="h-7 cursor-pointer gap-1 rounded-lg bg-destructive/15 px-2 text-[11px] font-medium text-destructive hover:bg-destructive/25 disabled:cursor-default disabled:opacity-50"
					>
						{isRemoving ? <Loader2 className="size-3 animate-spin" /> : null}
						<span>
							{isRemoving ? t("accounts.actions.removing") : t("accounts.actions.confirmRemove")}
						</span>
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={isRemoving}
						onClick={() => {
							setIsConfirmingRemove(false)
						}}
						className="h-7 cursor-pointer rounded-lg px-2 text-[11px] font-medium text-muted-foreground hover:bg-foreground/8 hover:text-foreground disabled:cursor-default disabled:opacity-50"
					>
						{t("common.cancel")}
					</Button>
				</div>
			) : (
				<Button
					type="button"
					variant="ghost"
					size="icon"
					disabled={isBusy}
					aria-label={t("accounts.actions.removeAria", { username: account.username })}
					title={t("accounts.actions.remove")}
					onClick={() => {
						setIsConfirmingRemove(true)
					}}
					className="size-7 shrink-0 cursor-pointer rounded-lg text-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:cursor-default disabled:opacity-50"
				>
					<Trash2 className="size-3.5" />
				</Button>
			)}
		</div>
	)
}

export default AccountCard
