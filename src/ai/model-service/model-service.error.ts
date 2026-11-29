/** A failed call to the host, with the HTTP status when there was one. */
export class ModelServiceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ModelServiceError';
  }
}
