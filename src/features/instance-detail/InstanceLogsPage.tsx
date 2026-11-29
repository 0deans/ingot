import LiveLogViewer from "@/features/instance-detail/components/LiveLogViewer"

interface InstanceLogsPageProps {
	instanceId: string
}

const InstanceLogsPage = ({ instanceId }: InstanceLogsPageProps) => {
	return <LiveLogViewer instanceId={instanceId} />
}

export default InstanceLogsPage
