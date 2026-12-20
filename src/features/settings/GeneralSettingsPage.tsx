import DeveloperSettingsCard from "@/features/settings/components/DeveloperSettingsCard"
import IntegrationsNetworkCard from "@/features/settings/components/IntegrationsNetworkCard"
import LauncherBehaviorCard from "@/features/settings/components/LauncherBehaviorCard"
import UpdatesVersionCard from "@/features/settings/components/UpdatesVersionCard"
import { isAndroidApp } from "@/shared/lib/platform"

const GeneralSettingsPage = () => {
	const isAndroid = isAndroidApp()

	return (
		<div className="flex flex-col gap-5">
			{!isAndroid && <LauncherBehaviorCard />}
			{!isAndroid && <UpdatesVersionCard />}
			<IntegrationsNetworkCard />
			<DeveloperSettingsCard />
		</div>
	)
}

export default GeneralSettingsPage
