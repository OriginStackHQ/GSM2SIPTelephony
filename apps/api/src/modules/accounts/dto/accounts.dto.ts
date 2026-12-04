import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const createAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: z.email().max(254),
});

export class CreateAccountDto extends createZodDto(createAccountSchema) {}

export const updateAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  email: z.email().max(254).optional(),
});

export class UpdateAccountDto extends createZodDto(updateAccountSchema) {}
