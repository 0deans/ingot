import { z } from "zod"
import type { ModLoaderType } from "@/bindings"
import { i18nMessage } from "@/shared/i18n/formI18n"

const MOD_LOADER_VALUES = [
	"vanilla",
	"fabric",
	"forge",
	"neoforge",
	"quilt",
	"horizon",
] as const satisfies readonly ModLoaderType[]

export const createInstanceFormSchema = (existingInstanceNames: ReadonlySet<string>) => {
	return z
		.object({
			name: z
				.string()
				.trim()
				.min(1, i18nMessage("instances.validation.nameRequired"))
				.max(64, i18nMessage("instances.validation.nameTooLong"))
				.refine((value) => {
					return !existingInstanceNames.has(value.toLowerCase())
				}, i18nMessage("instances.validation.nameExists")),
			loader: z.enum(MOD_LOADER_VALUES),
			gameVersion: z
				.string()
				.trim()
				.min(1, i18nMessage("instances.validation.gameVersionRequired")),
			loaderVersion: z.string(),
			group: z.string(),
			colorTag: z.string().nullable(),
			iconSpec: z.string().nullable(),
		})
		.superRefine((values, ctx) => {
			const needsLoaderVersion = values.loader !== "vanilla" && values.loader !== "horizon"
			if (needsLoaderVersion && values.loaderVersion.trim().length === 0) {
				ctx.addIssue({
					code: "custom",
					path: ["loaderVersion"],
					message: i18nMessage("play.create.loaderVersionRequired"),
				})
			}
		})
}

export const importInstanceFormSchema = z.object({
	sourcePath: z.string().trim().min(1, i18nMessage("instances.validation.importSourceRequired")),
	name: z
		.string()
		.trim()
		.min(1, i18nMessage("instances.validation.nameRequired"))
		.max(64, i18nMessage("instances.validation.nameTooLong")),
})

export const createImportInstanceFormSchema = (existingInstanceNames: ReadonlySet<string>) => {
	return z.object({
		sourcePath: z.string().trim().min(1, i18nMessage("instances.validation.importSourceRequired")),
		name: z
			.string()
			.trim()
			.min(1, i18nMessage("instances.validation.nameRequired"))
			.max(64, i18nMessage("instances.validation.nameTooLong"))
			.refine((value) => {
				return !existingInstanceNames.has(value.toLowerCase())
			}, i18nMessage("instances.validation.nameExists")),
	})
}

export type CreateInstanceFormValues = z.infer<ReturnType<typeof createInstanceFormSchema>>
export type ImportInstanceFormValues = z.infer<typeof importInstanceFormSchema>
