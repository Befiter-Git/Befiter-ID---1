import { z } from "zod";
import { isValidDateOfBirth } from "@shared/schema";

export const DATE_OF_BIRTH_APPS = ["befiter_com", "befiter_store"] as const;

export type DateOfBirthApp = typeof DATE_OF_BIRTH_APPS[number];

export class DateOfBirthUpdateError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "DateOfBirthUpdateError";
  }
}

export function isDateOfBirthApp(appName: string | undefined): appName is DateOfBirthApp {
  return DATE_OF_BIRTH_APPS.includes(appName as DateOfBirthApp);
}

export const dateOfBirthUpdateRequestSchema = z.object({
  appUserId: z.string().trim().min(1).max(200),
  dateOfBirth: z.string().refine((value) => isValidDateOfBirth(value), {
    message: "Must be a valid YYYY-MM-DD date that is not in the future",
  }),
  expectedDateOfBirth: z.union([
    z.string().refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)),
    z.null(),
  ]),
}).strict();
