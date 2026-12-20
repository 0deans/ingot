import GameDataSyncCard from "@/features/settings/components/GameDataSyncCard"
import JavaMemoryCard from "@/features/settings/components/JavaMemoryCard"
import WindowDisplayCard from "@/features/settings/components/WindowDisplayCard"
import { isAndroidApp } from "@/shared/lib/platform"

const GameSettingsPage = () => {
	const isAndroid = isAndroidApp()

	return (
		<div className="flex flex-col gap-5">
			<JavaMemoryCard />
			{!isAndroid && <WindowDisplayCard />}
			<GameDataSyncCard />
		</div>
	)
}

export default GameSettingsPage
