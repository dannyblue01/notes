import { z } from 'zod';

/**
 * Input validation at the trust boundary. Everything a client sends is
 * untrusted: schemas are strict (unknown keys rejected) and bounded (length
 * limits), so oversized or shape-shifted payloads die here with a 400 —
 * before any of it reaches the database.
 */

export const noteCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    content: z.string().max(10_000).default(''),
  })
  .strict();

export const noteUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    content: z.string().max(10_000).optional(),
    /** Optimistic-concurrency token: the note's updatedAt as last seen by the client. */
    updatedAt: z.string().datetime().optional(),
  })
  .strict()
  .refine((d) => d.title !== undefined || d.content !== undefined, {
    message: 'Provide at least one of: title, content',
  });

export const noteIdSchema = z.string().uuid();

/** Cognito subs are UUIDs too. */
export const userIdSchema = z.string().uuid();

export const shareCreateSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    role: z.enum(['viewer', 'editor']),
  })
  .strict();
