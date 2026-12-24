/**
 * `synthesisModel` names the model the platform's provider key pays for,
 * so only the platform operator chooses it (an eval comparing models).
 * From anyone else the field is dropped and the deployment's model
 * answers: accepted as before, never an error, never a caller's choice.
 */
export function withOperatorModelOnly<T extends { synthesisModel?: string }>(
  body: T,
  operator: boolean,
): T {
  if (operator || body.synthesisModel === undefined) return body;
  const { synthesisModel: _ignored, ...rest } = body;
  return rest as T;
}
