import LogUploadedBanner from "@/features/instance-detail/components/log-viewer/LogUploadedBanner"
import { LogViewerProvider } from "@/features/instance-detail/components/log-viewer/LogViewerContext"
import LogViewerToolbar from "@/features/instance-detail/components/log-viewer/LogViewerToolbar"
import LogViewport from "@/features/instance-detail/components/log-viewer/LogViewport"

interface LiveLogViewerProps {
	instanceId: string
}

const LiveLogViewer = ({ instanceId }: LiveLogViewerProps) => {
	return (
		<LogViewerProvider instanceId={instanceId}>
			<div className="flex flex-col gap-3.5">
				<LogViewerToolbar />
				<LogUploadedBanner />
				<LogViewport />
			</div>
		</LogViewerProvider>
	)
}

export default LiveLogViewer
