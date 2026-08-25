import { z } from 'zod';
import { MAX_PASSWORD_BYTES } from '../../lib/passwords.js';

/**
 * Password policy follows NIST SP 800-63B: length is the primary control, and
 * composition rules (must contain a symbol, etc.) are deliberately not imposed
 * because they push users toward predictable substitutions. We do reject the
 * handful of passwords that show up in every breach corpus.
 */
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwertyuiop', 'letmein123', 'iloveyou1', 'welcome123', 'admin123', 'changeme',
]);

export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters long.')
  .max(MAX_PASSWORD_BYTES, `Password must be at most ${MAX_PASSWORD_BYTES} characters long.`)
  .refine((value) => !COMMON_PASSWORDS.has(value.toLowerCase()), {
    message: 'That password appears in known breach lists. Please choose another.',
  });

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(254) // RFC 5321 maximum
  .email('Enter a valid email address.');

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, 'Display name is required.')
  .max(80, 'Display name must be at most 80 characters.');

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.').max(MAX_PASSWORD_BYTES),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(MAX_PASSWORD_BYTES),
  newPassword: passwordSchema,
});

export const updateProfileSchema = z.object({
  displayName: displayNameSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
