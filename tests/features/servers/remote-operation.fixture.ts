import type { RemoteOperationResult } from "@/bindings"

type RemoteOperationIdentity = Pick<
	RemoteOperationResult,
	"sessionId" | "peerId" | "operationId" | "serverId" | "actionCategory"
>

export const successfulRemoteOperation = (
	identity: RemoteOperationIdentity,
): RemoteOperationResult => {
	return {
		...identity,
		status: { kind: "succeeded" },
		outcomeDetail: null,
		issuedAtUnixMs: 1_700_000_000_000,
		createdAtUnixMs: 1_700_000_000_000,
		expiresAtUnixMs: 1_700_000_300_000,
		updatedAtUnixMs: 1_700_000_000_500,
	}
}
