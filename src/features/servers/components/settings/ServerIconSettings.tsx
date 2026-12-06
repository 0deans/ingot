import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query"
import { ImagePlus, Server } from "lucide-react"
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { serverKeys, useServerIcon, useSetServerIcon } from "@/features/servers/api/serversApi"
import ServerIconEditor, {
	PNG_DATA_URL,
	type ServerIconOptions,
} from "@/features/servers/components/settings/ServerIconEditor"
import SettingsDraftGuard from "@/features/servers/components/settings/SettingsDraftGuard"
import SettingsSection from "@/features/servers/components/settings/SettingsSection"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface ServerIconSettingsProps {
	serverId: string
	editable: boolean
}

interface SavedIconEdit {
	output: string
	source: File | string
	options: ServerIconOptions
}

const MAX_ICON_BYTES = 4 * 1024 * 1024
const SUPPORTED_IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

const ServerIconSettings = ({ serverId, editable }: ServerIconSettingsProps) => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const icon = useServerIcon(serverId)
	const setIcon = useSetServerIcon()
	const editKey = serverKeys.iconEdit(serverId)
	const { data: savedEdit } = useQuery<SavedIconEdit>({
		queryKey: editKey,
		queryFn: skipToken,
		gcTime: Infinity,
	})

	const fileInputRef = useRef<HTMLInputElement>(null)
	const inFlight = useRef(false)

	const [source, setSource] = useState<File>()
	const [revision, setRevision] = useState(0)
	const [dirty, setDirty] = useState(false)
	const saving = setIcon.isPending
	const [error, setError] = useState<string | null>(null)

	const iconSource = icon.data?.startsWith(PNG_DATA_URL) ? icon.data : null
	const currentEdit = savedEdit?.output === iconSource ? savedEdit : undefined
	const editorSource = source ?? currentEdit?.source ?? iconSource
	const uploadLabel = editorSource
		? t("servers.settings.changeIcon", { defaultValue: "Change image" })
		: t("servers.settings.uploadIcon", { defaultValue: "Choose an image" })

	const selectFile = (file: File) => {
		if (!editable || inFlight.current) {
			return
		}
		if (!SUPPORTED_IMAGES.has(file.type) || file.size === 0 || file.size > MAX_ICON_BYTES) {
			setError(
				t("servers.settings.iconFormat", {
					defaultValue: "Choose a PNG, JPEG, WebP, or GIF up to 4 MB.",
				}),
			)
			return
		}

		setError(null)
		setRevision((previous) => {
			return previous + 1
		})
		setSource(file)
	}

	const saveIcon = async (base64Data: string, options: ServerIconOptions) => {
		if (!editable || inFlight.current || !editorSource) {
			return
		}
		inFlight.current = true
		try {
			await setIcon.mutateAsync({ serverId, base64Data })
			queryClient.setQueryData<SavedIconEdit>(editKey, {
				output: base64Data,
				source: editorSource,
				options,
			})
			queryClient.setQueryData(serverKeys.icon(serverId), base64Data)
			setDirty(false)
			setRevision((previous) => {
				return previous + 1
			})
			setSource(undefined)
			toast.success(t("servers.settings.iconSaved", { defaultValue: "Server icon saved" }))
		} finally {
			inFlight.current = false
		}
	}

	const imageAction = (
		<Button
			type="button"
			variant="outline"
			size="sm"
			className="max-w-full whitespace-normal pointer-coarse:min-h-11"
			disabled={!editable || saving || icon.isPending}
			onClick={() => {
				fileInputRef.current?.click()
			}}
		>
			<ImagePlus aria-hidden="true" />
			{uploadLabel}
		</Button>
	)

	return (
		<SettingsSection
			action={imageAction}
			title={t("servers.settings.serverIcon", { defaultValue: "Server icon" })}
		>
			{editorSource ? (
				<ServerIconEditor
					key={`${revision}:${iconSource ?? ""}`}
					source={editorSource}
					savedOptions={source ? undefined : currentEdit?.options}
					replacement={source !== undefined}
					editable={editable}
					saving={saving}
					onDirtyChange={setDirty}
					onSave={saveIcon}
					onClose={() => {
						setSource(undefined)
						setDirty(false)
						setRevision((previous) => {
							return previous + 1
						})
					}}
				/>
			) : (
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<Server aria-hidden="true" className="size-4 shrink-0" />
					{t("servers.settings.defaultIcon", { defaultValue: "Default icon" })}
				</div>
			)}
			<input
				ref={fileInputRef}
				type="file"
				hidden
				accept="image/png,image/jpeg,image/webp,image/gif"
				onChange={(event) => {
					const input = event.currentTarget
					const file = input.files?.item(0)
					input.value = ""
					if (file) {
						selectFile(file)
					}
				}}
			/>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
			{icon.isError && (
				<div className="flex flex-wrap items-center gap-2">
					<p role="alert" className="text-xs text-destructive">
						{getApiErrorMessage(
							icon.error,
							t("servers.settings.iconLoadFailed", {
								defaultValue: "Could not read the server icon.",
							}),
						)}
					</p>
					<Button
						type="button"
						variant="outline"
						onClick={() => {
							void icon.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			<SettingsDraftGuard dirty={dirty || source !== undefined || saving} saving={saving} />
		</SettingsSection>
	)
}

export default ServerIconSettings
