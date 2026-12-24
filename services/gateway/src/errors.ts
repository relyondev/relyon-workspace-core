/** `unavailable`: layanan luar (misalnya Hindsight) belum dihubungkan, mati, atau terlalu lama menjawab. Bukan bug gateway. */
export type ErrorCode = 'bad_request' | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'rate_limited' | 'internal' | 'unavailable';

const STATUS = { bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409, rate_limited: 429, internal: 500, unavailable: 503 } as const;

export class AppError extends Error {
  readonly status: (typeof STATUS)[ErrorCode];
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.status = STATUS[code];
  }
}
