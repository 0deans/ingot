import { useNavigate } from "@tanstack/react-router"
import { AlertCircle, Loader2, Plus, RefreshCw, User } from "lucide-react"
import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import AccountCard from "@/features/settings/components/AccountCard"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"

const AccountsSettingsPage = () => {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const { accounts, activeAccount, isLoading, isError, error, refetch } = useActiveAccount()

	const handleAddAccount = useCallback(() => {
		void navigate({ to: "/accounts/add" })
	}, [navigate])

	const handleRetry = useCallback(() => {
		void refetch()
	}, [refetch])

	const renderAccountsContent = () => {
		if (isLoading) {
			return (
				<div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-foreground/2 px-4 py-8 text-[12.5px] text-muted-foreground">
					<Loader2 className="size-4 animate-spin text-primary" />
					<span>{t("accounts.actions.loading")}</span>
				</div>
			)
		}

		if (isError) {
			return (
				<div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-7 text-center">
					<div className="flex size-9 items-center justify-center rounded-xl bg-destructive/12 text-destructive">
						<AlertCircle className="size-4.5" />
					</div>
					<div className="space-y-1">
						<p className="text-[13px] font-medium text-foreground">
							{t("accounts.actions.loadError")}
						</p>
						<p className="max-w-md text-[11.5px] text-muted-foreground">
							{getApiErrorMessage(error, t("accounts.actions.loadError"))}
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={handleRetry}
						className="cursor-pointer rounded-xl px-3 text-[12px]"
					>
						<RefreshCw className="size-3.5 shrink-0" />
						<span>{t("accounts.actions.retry")}</span>
					</Button>
				</div>
			)
		}

		if (accounts.length === 0) {
			return (
				<div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-foreground/2 px-4 py-8 text-center">
					<div className="flex size-10 items-center justify-center rounded-xl bg-foreground/6 text-muted-foreground">
						<User className="size-5" />
					</div>
					<div className="space-y-1">
						<p className="text-[13px] font-semibold text-foreground">{t("accounts.empty.title")}</p>
						<p className="max-w-sm text-[11.5px] leading-relaxed text-muted-foreground">
							{t("accounts.empty.description")}
						</p>
					</div>
					<Button
						type="button"
						onClick={handleAddAccount}
						className="cursor-pointer rounded-xl px-3.5 text-[12px] font-semibold"
					>
						<Plus className="size-3.5 shrink-0" />
						<span>{t("settings.accounts.addAccount")}</span>
					</Button>
				</div>
			)
		}

		return (
			<div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 lg:grid-cols-3">
				{accounts.map((acc) => {
					const isActive = activeAccount !== null && acc.id === activeAccount.id
					return <AccountCard key={acc.id} account={acc} isActive={isActive} />
				})}
			</div>
		)
	}

	return (
		<section className="@container flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
			<div className="flex flex-col gap-2.5 @md:flex-row @md:items-start @md:justify-between">
				<div className="min-w-0 flex-1">
					<h2 className="text-[13.5px] font-semibold text-foreground">
						{t("settings.accounts.title")}
					</h2>
					<p className="text-[11.5px] leading-relaxed text-muted-foreground">
						{t("settings.accounts.description")}
					</p>
				</div>
				<Button
					type="button"
					onClick={handleAddAccount}
					className="shrink-0 cursor-pointer rounded-xl px-3 text-[12px] font-semibold"
				>
					<Plus className="size-3.5 shrink-0" />
					<span>{t("settings.accounts.addAccount")}</span>
				</Button>
			</div>

			{renderAccountsContent()}
		</section>
	)
}

export default AccountsSettingsPage
