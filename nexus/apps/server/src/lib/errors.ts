export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
  }
}
export const notFound = (what = 'resource') => new AppError(404, 'not_found', `${what} not found`);
export const forbidden = (msg = 'forbidden') => new AppError(403, 'forbidden', msg);
export const badRequest = (msg = 'bad request', details?: unknown) => new AppError(400, 'bad_request', msg, details);
export const unauthorized = () => new AppError(401, 'unauthorized', 'authentication required');
export const conflict = (msg = 'conflict') => new AppError(409, 'conflict', msg);
export const unavailable = (msg = 'service unavailable') => new AppError(503, 'unavailable', msg);
