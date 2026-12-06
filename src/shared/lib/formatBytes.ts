export const formatBytes = (bytes: number): string => {
	if (bytes < 1024) {
		return `${bytes} B`
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`
	}
	if (bytes < 1024 ** 3) {
		return `${(bytes / 1024 ** 2).toFixed(1)} MB`
	}
	if (bytes < 1024 ** 4) {
		return `${(bytes / 1024 ** 3).toFixed(1)} GB`
	}
	return `${(bytes / 1024 ** 4).toFixed(1)} TB`
}
