import { type FormEvent, useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
	useServerConfigFileContent,
	useServerConfigFiles,
	useWriteServerConfigFile,
} from "@/features/servers/api/serverConfigApi"
import SettingsDraftGuard from "@/features/servers/components/settings/SettingsDraftGuard"
import SettingsSection from "@/features/servers/components/settings/SettingsSection"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { toast } from "@/shared/ui/sonner"
import { Textarea } from "@/shared/ui/textarea"

interface ServerConfigFilesSettingsProps {
	serverId: string
	editable: boolean
}

interface FileDraft {
	baseline: string
	content: string
}

const ServerConfigFilesSettings = ({ serverId, editable }: ServerConfigFilesSettingsProps) => {
	const { t } = useTranslation()
	const id = useId()
	const files = useServerConfigFiles(serverId)
	const write = useWriteServerConfigFile()

	const inFlight = useRef(false)

	const [path, setPath] = useState("")
	const [draft, setDraft] = useState<FileDraft | null>(null)
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string | null>(null)

	const file = useServerConfigFileContent(serverId, path)
	const available = files.data ?? []
	const dirty = draft !== null && draft.content !== draft.baseline
	const content = draft?.content ?? file.data
	const canSave = editable && dirty && !saving
	const chooseFileLabel = t("servers.settings.selectFile", {
		defaultValue: "Select a configuration file",
	})

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (!draft || !canSave || !path || inFlight.current) {
			return
		}

		inFlight.current = true
		setSaving(true)
		setError(null)

		try {
			const latest = await file.refetch({ throwOnError: true })
			if (latest.data !== draft.baseline) {
				setError(
					t("servers.settings.fileChanged", {
						defaultValue:
							"This file changed elsewhere. Discard your draft to review the latest version.",
					}),
				)
				return
			}
			await write.mutateAsync({ serverId, path, content: draft.content })
			setDraft(null)
			toast.success(t("servers.settings.saved", { defaultValue: "Server settings saved" }))
		} catch (failure: unknown) {
			setError(
				getApiErrorMessage(
					failure,
					t("servers.settings.fileSaveFailed", {
						defaultValue: "Could not save the configuration file.",
					}),
				),
			)
		} finally {
			inFlight.current = false
			setSaving(false)
		}
	}

	return (
		<SettingsSection
			title={t("servers.settings.configFiles", { defaultValue: "Configuration files" })}
		>
			{files.isPending && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{files.isError && (
				<div className="flex flex-wrap items-center gap-2">
					<p role="alert" className="text-xs text-destructive">
						{getApiErrorMessage(
							files.error,
							t("servers.settings.fileListFailed", {
								defaultValue: "Could not list configuration files.",
							}),
						)}
					</p>
					<Button
						type="button"
						variant="outline"
						onClick={() => {
							void files.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{files.isSuccess && available.length === 0 && (
				<p className="text-xs text-muted-foreground">
					{t("servers.settings.noFiles", { defaultValue: "No additional configuration files." })}
				</p>
			)}
			{available.length > 0 && (
				<Select
					value={path}
					disabled={dirty || saving}
					onValueChange={(value) => {
						if (value !== null) {
							setPath(value)
							setDraft(null)
							setError(null)
						}
					}}
				>
					<SelectTrigger
						aria-label={chooseFileLabel}
						className="min-h-11 w-full min-w-0 pointer-fine:min-h-0"
					>
						<SelectValue>{path || chooseFileLabel}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{available.map((entry) => {
							return (
								<SelectItem
									className="wrap-anywhere whitespace-normal"
									key={entry.path}
									value={entry.path}
								>
									{entry.path}
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
			)}
			{path && file.isPending && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{path && file.isError && (
				<div className="flex flex-wrap items-center gap-2">
					<p role="alert" className="text-xs text-destructive">
						{getApiErrorMessage(
							file.error,
							t("servers.settings.fileLoadFailed", {
								defaultValue: "Could not read the configuration file.",
							}),
						)}
					</p>
					<Button
						type="button"
						variant="outline"
						onClick={() => {
							void file.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{content !== undefined && (
				<form
					className="flex min-w-0 flex-col gap-3"
					onSubmit={(event) => {
						void save(event)
					}}
				>
					<label className="text-xs font-medium wrap-anywhere" htmlFor={id}>
						{path}
					</label>
					<Textarea
						id={id}
						value={content}
						readOnly={!editable || saving}
						spellCheck={false}
						className="max-h-96 min-h-40 resize-y overflow-auto font-mono text-xs"
						onChange={(event) => {
							const next = event.currentTarget.value
							setDraft((previous) => {
								return { content: next, baseline: previous?.baseline ?? content }
							})
							setError(null)
						}}
					/>
					{dirty && (
						<p className="text-xs text-muted-foreground">
							{t("servers.settings.fileDraft", {
								defaultValue: "Save or discard this draft before opening another file.",
							})}
						</p>
					)}
					{error && (
						<p role="alert" className="text-xs text-destructive">
							{error}
						</p>
					)}
					<div className="flex flex-wrap justify-end gap-2">
						<Button
							type="button"
							variant="outline"
							disabled={!dirty || saving}
							onClick={() => {
								setDraft(null)
								setError(null)
							}}
						>
							{t("common.discard")}
						</Button>
						<Button type="submit" disabled={!canSave}>
							{t("common.saveChanges")}
						</Button>
					</div>
				</form>
			)}
			<SettingsDraftGuard dirty={dirty} saving={saving} />
		</SettingsSection>
	)
}

export default ServerConfigFilesSettings
