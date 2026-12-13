import RemoteAuditCard from "@/features/settings/components/RemoteAuditCard"
import RemoteDevicesCard from "@/features/settings/components/RemoteDevicesCard"
import RemoteHostingCard from "@/features/settings/components/RemoteHostingCard"
import RemotePairingCard from "@/features/settings/components/RemotePairingCard"
import RemoteReconciliationCard from "@/features/settings/components/RemoteReconciliationCard"

const RemoteAccessSettingsPage = () => {
	return (
		<div className="grid gap-4">
			<RemoteReconciliationCard />
			<RemoteHostingCard />
			<RemotePairingCard />
			<RemoteDevicesCard />
			<RemoteAuditCard />
		</div>
	)
}

export default RemoteAccessSettingsPage
