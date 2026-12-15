import { z } from 'zod';

const paginationSchema = z.object({
  page: z.coerce.number()
    .int().min(1).max(100000).default(1),

  limit: z.coerce.number()
    .int().min(1).max(100).default(20)
});

export function getPagination(query) {
  const result = paginationSchema.safeParse(query);

  if (!result.success) {
    const error = new Error('Invalid pagination parameters');
    error.status = 400;
    throw error;
  }

  const { page, limit } = result.data;

  return {
    page,
    limit,
    skip: (page - 1) * limit
  };
}

export function validateId(id) {
  if (!z.string().uuid().safeParse(id).success) {
    const error = new Error('Invalid resource ID');
    error.status = 400;
    throw error;
  }

  return id;
}