import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { serverKeys } from "@/features/servers/api/serversApi"

interface PlayerSample {
	online: number
	capacity: number
	sampledAt: number
	pid: number
}

interface PlayerHistory {
	values: number[]
	capacity: number
	sampledAt: number
	pid: number
}

export const useServerPlayerHistory = (serverId: string, sample?: PlayerSample) => {
	const queryClient = useQueryClient()
	const { data } = useQuery<PlayerHistory>({
		queryKey: serverKeys.playerHistory(serverId),
		queryFn: skipToken,
		gcTime: Infinity,
	})
	const { online, capacity, sampledAt, pid } = sample ?? {}

	useEffect(() => {
		if (
			online === undefined ||
			capacity === undefined ||
			sampledAt === undefined ||
			pid === undefined
		) {
			return
		}

		queryClient.setQueryData<PlayerHistory>(serverKeys.playerHistory(serverId), (previous) => {
			if (!previous || previous.pid !== pid) {
				return { values: [online], capacity, sampledAt, pid }
			}
			if (sampledAt <= previous.sampledAt) {
				return previous
			}
			return { values: [...previous.values.slice(-59), online], capacity, sampledAt, pid }
		})
	}, [capacity, online, pid, queryClient, sampledAt, serverId])

	return data
}
