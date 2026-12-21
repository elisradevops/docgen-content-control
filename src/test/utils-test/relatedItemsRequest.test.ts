import { normalizeRelatedItemsRequest } from '../../utils/relatedItemsRequest';

describe('normalizeRelatedItemsRequest', () => {
  test('returns the current relatedItemsRequest as-is', () => {
    const relatedItemsRequest = { relatedItemsMode: 'query', relatedItemsQuery: { wiql: { href: 'q' } } };
    expect(normalizeRelatedItemsRequest({ relatedItemsRequest })).toBe(relatedItemsRequest);
  });

  test('maps a legacy linkedMomRequest sent by an older frontend', () => {
    const data = { linkedMomRequest: { linkedMomMode: 'query', linkedMomQuery: { wiql: { href: 'q' } } } };
    expect(normalizeRelatedItemsRequest(data)).toEqual({
      relatedItemsMode: 'query',
      relatedItemsQuery: { wiql: { href: 'q' } },
    });
  });

  test('prefers relatedItemsRequest when both shapes are sent', () => {
    const data = {
      relatedItemsRequest: { relatedItemsMode: 'relation' },
      linkedMomRequest: { linkedMomMode: 'query' },
    };
    expect(normalizeRelatedItemsRequest(data)).toEqual({ relatedItemsMode: 'relation' });
  });

  test('returns undefined when neither shape is sent', () => {
    expect(normalizeRelatedItemsRequest(undefined)).toBeUndefined();
    expect(normalizeRelatedItemsRequest({})).toBeUndefined();
  });
});
