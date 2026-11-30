import { z } from "zod";
import { CODE_PATTERN, RESERVED_CODES } from "./code.ts";

export const MAX_URL_LENGTH = 2048;

export const UrlSchema = z
  .string()
  .trim()
  .max(MAX_URL_LENGTH, `URL must be at most ${MAX_URL_LENGTH} characters`)
  // http/https only: blocks javascript:, data:, file: etc., which could be used to
  // run script or read local files when someone clicks the short link.
  .pipe(z.url({ protocol: /^https?$/, error: "must be a valid http(s) URL" }));

export const CustomCodeSchema = z
  .string()
  .regex(CODE_PATTERN, "must be 4-32 characters of A-Z, a-z, 0-9, _ or -")
  .refine((c) => !RESERVED_CODES.has(c.toLowerCase()), "this code is reserved");

export const CreateLinkBody = z.object({
  url: UrlSchema,
  customCode: CustomCodeSchema.optional(),
});
export type CreateLinkInput = z.infer<typeof CreateLinkBody>;
