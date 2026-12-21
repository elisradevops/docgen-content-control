/**
 * Returns the request's Related Items settings.
 *
 * Callers built before the "Linked MOM" -> "Related Items" rename send `linkedMomRequest`
 * with `linkedMomMode` / `linkedMomQuery`; that legacy shape is mapped to the current one.
 * legacy Linked MOM name — keep until every deployment runs the Related Items versions.
 */
export function normalizeRelatedItemsRequest(data: any): any {
  if (!data) return undefined;
  if (data.relatedItemsRequest) return data.relatedItemsRequest;
  const legacy = data.linkedMomRequest;
  if (!legacy) return undefined;
  const { linkedMomMode, linkedMomQuery, ...rest } = legacy;
  return {
    ...rest,
    ...(linkedMomMode !== undefined && { relatedItemsMode: linkedMomMode }),
    ...(linkedMomQuery !== undefined && { relatedItemsQuery: linkedMomQuery }),
  };
}
