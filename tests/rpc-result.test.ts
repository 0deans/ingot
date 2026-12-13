import { describe, expect, it } from "vitest"
import type { ApiError } from "@/bindings"
import { extractApiError, getApiErrorMessage, isApiError } from "@/shared/api/apiError"

const ALL_API_ERROR_KINDS: ApiError["kind"][] = [
	"invalidInput",
	"notFound",
	"conflict",
	"unauthorized",
	"cancelled",
	"providerUnavailable",
	"storageFailure",
	"incompleteRecovery",
	"internal",
]

describe("apiError helpers", () => {
	it("validates all ApiError kinds with isApiError and extractApiError", () => {
		for (const kind of ALL_API_ERROR_KINDS) {
			const error: ApiError = { kind, message: `Failure for ${kind}` }
			expect(isApiError(error)).toBe(true)
			expect(extractApiError(error)).toEqual(error)
		}
	})

	it("rejects null, primitives, and malformed error objects", () => {
		const invalidValues: unknown[] = [
			null,
			undefined,
			"error",
			42,
			{},
			{ kind: "internal" },
			{ message: "missing kind" },
			{ kind: "unknownKind", message: "bad kind" },
			{ kind: "internal", message: 123 },
			{ kind: 123, message: "numeric kind" },
		]

		for (const value of invalidValues) {
			expect(isApiError(value)).toBe(false)
			expect(extractApiError(value)).toBeNull()
		}
	})

	it("formats ApiError, Error, and string messages with trimmed fallback handling", () => {
		const fallback = "Fallback message"

		expect(
			getApiErrorMessage(
				{ kind: "incompleteRecovery", message: "  Recovery required  " },
				fallback,
			),
		).toBe("Recovery required")
		expect(getApiErrorMessage({ kind: "storageFailure", message: "   " }, fallback)).toBe(fallback)

		expect(getApiErrorMessage(new Error("  Disk full  "), fallback)).toBe("Disk full")
		expect(getApiErrorMessage(new Error("   "), fallback)).toBe(fallback)

		expect(getApiErrorMessage("  Connection closed  ", fallback)).toBe("Connection closed")
		expect(getApiErrorMessage("  \t ", fallback)).toBe(fallback)

		expect(getApiErrorMessage({ detail: "opaque" }, fallback)).toBe(fallback)
		expect(getApiErrorMessage(null, fallback)).toBe(fallback)
	})
})
