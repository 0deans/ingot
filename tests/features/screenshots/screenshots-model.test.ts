import { describe, expect, it } from "vitest"
import type { ScreenshotInfo } from "@/bindings"
import {
	countScreenshotsByInstance,
	filterScreenshots,
	sortScreenshots,
} from "@/features/screenshots/screenshotsModel"

const SCREENSHOTS: ScreenshotInfo[] = [
	{
		id: "inst-1_2025-01-01.png",
		instanceId: "inst-1",
		instanceName: "Fabric 1.21.4",
		fileName: "2025-01-01.png",
		filePath: "/inst-1/screenshots/2025-01-01.png",
		thumbnailPath: null,
		fileSizeBytes: 500_000,
		createdAt: 1000,
		modifiedAt: 2000,
	},
	{
		id: "bedrock_capture.jpg",
		instanceId: "bedrock",
		instanceName: "Bedrock Edition",
		fileName: "capture.jpg",
		filePath: "/bedrock/capture.jpg",
		thumbnailPath: "/cache/thumb.jpg",
		fileSizeBytes: 1_200_000,
		createdAt: 3000,
		modifiedAt: 3000,
	},
]

describe("screenshotsModel", () => {
	it("filters screenshots by instance and query", () => {
		expect(filterScreenshots(SCREENSHOTS, { instanceId: null, query: "" })).toHaveLength(2)
		expect(filterScreenshots(SCREENSHOTS, { instanceId: "bedrock", query: "" })).toHaveLength(1)
		expect(filterScreenshots(SCREENSHOTS, { instanceId: null, query: "2025" })).toHaveLength(1)
	})

	it("sorts screenshots by date, name, and size", () => {
		expect(sortScreenshots(SCREENSHOTS, "date-desc")[0]?.id).toBe("bedrock_capture.jpg")
		expect(sortScreenshots(SCREENSHOTS, "name-asc")[0]?.id).toBe("inst-1_2025-01-01.png")
		expect(sortScreenshots(SCREENSHOTS, "size-asc")[0]?.id).toBe("inst-1_2025-01-01.png")
	})

	it("counts screenshots per instance", () => {
		const counts = countScreenshotsByInstance(SCREENSHOTS)
		expect(counts.get("inst-1")).toBe(1)
		expect(counts.get("bedrock")).toBe(1)
	})
})
