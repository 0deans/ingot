import { useState } from "react"
import ContentBulkActionsBar from "@/features/instance-detail/components/content/ContentBulkActionsBar"
import ContentListSection from "@/features/instance-detail/components/content/ContentListSection"
import ContentToolbar from "@/features/instance-detail/components/content/ContentToolbar"
import ContentUpdatesDialog from "@/features/instance-detail/components/content/ContentUpdatesDialog"
import { InstanceContentProvider } from "@/features/instance-detail/components/content/InstanceContentContext"

interface InstanceContentPageProps {
	instanceId: string
}

const InstanceContentPage = ({ instanceId }: InstanceContentPageProps) => {
	const [headerStackEl, setHeaderStackEl] = useState<HTMLDivElement | null>(null)

	return (
		<InstanceContentProvider instanceId={instanceId}>
			<div className="flex flex-col">
				<div ref={setHeaderStackEl}>
					<ContentToolbar />
					<ContentBulkActionsBar />
				</div>

				<ContentListSection headerStackEl={headerStackEl} />
				<ContentUpdatesDialog />
			</div>
		</InstanceContentProvider>
	)
}

export default InstanceContentPage
