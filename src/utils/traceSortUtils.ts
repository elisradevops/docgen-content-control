// Pure helpers for reordering Trace Analysis query-mode rows instead of using the ADO query's own
// ORDER BY: Test Case -> Requirement by test-suite order (DFS pre-order, matching the generated
// test-description section), Requirement -> Test Case by backlog order (Stack Rank, then ID).
// Used only when traceAnalysisRequest.sortBy[direction] is 'suite' (test-req) / 'backlog' (req-test).

/**
 * Builds a testCaseId -> suite ordinal index from the DFS-ordered suite list produced by
 * TestDataFactory.fetchTestData() (this.testDataRaw.suites: { temp: suite, testCases }[]).
 * First occurrence wins if a test case were ever to appear under more than one suite.
 */
export function buildSuiteOrdinalIndex(suites: Array<{ testCases?: Array<{ id: any }> }>): Map<number, number> {
  const ordinalByTestCaseId = new Map<number, number>();
  let ordinal = 0;
  for (const suite of suites || []) {
    for (const testCase of suite?.testCases || []) {
      const id = Number(testCase?.id);
      if (!Number.isNaN(id) && !ordinalByTestCaseId.has(id)) {
        ordinalByTestCaseId.set(id, ordinal);
      }
      ordinal++; // increments even on a duplicate/invalid id: ordinal is a DFS position counter, not an entry count

    }
  }
  return ordinalByTestCaseId;
}

function ordinalOf(id: any, ordinalByTestCaseId: Map<number, number>): number {
  const ordinal = ordinalByTestCaseId.get(Number(id));
  return ordinal === undefined ? Number.POSITIVE_INFINITY : ordinal;
}

/**
 * Test Case -> Requirement direction: source rows ARE test cases, so sort them directly
 * by their own suite ordinal. Stable sort preserves prior (query) order among ties/missing.
 */
export function sortSourceTargetsMapByTestCaseSuite(
  sourceTargetsMap: Map<any, any[]>,
  ordinalByTestCaseId: Map<number, number>
): Map<any, any[]> {
  const sortedEntries = [...sourceTargetsMap.entries()].sort(
    ([sourceA], [sourceB]) => ordinalOf(sourceA?.id, ordinalByTestCaseId) - ordinalOf(sourceB?.id, ordinalByTestCaseId)
  );
  return new Map(sortedEntries);
}

/** Work item fields that hold the backlog position, in order of preference (Agile/CMMI, then Scrum). */
export const BACKLOG_ORDER_FIELDS = ['Microsoft.VSTS.Common.StackRank', 'Microsoft.VSTS.Common.BacklogPriority'];

/**
 * Builds a workItemId -> backlog position (Stack Rank) index from fully populated work items.
 * Items without a finite value are left out, so they sort last.
 */
export function buildBacklogRankIndex(workItems: any[]): Map<number, number> {
  const rankById = new Map<number, number>();
  for (const workItem of workItems || []) {
    const id = Number(workItem?.id);
    if (Number.isNaN(id)) continue;
    for (const field of BACKLOG_ORDER_FIELDS) {
      const raw = workItem?.fields?.[field];
      const rank = typeof raw === 'number' ? raw : raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
      if (Number.isFinite(rank)) {
        rankById.set(id, rank);
        break;
      }
    }
  }
  return rankById;
}

function backlogRankOf(id: any, rankById: Map<number, number>): number {
  const rank = rankById.get(Number(id));
  return rank === undefined ? Number.POSITIVE_INFINITY : rank;
}

/**
 * Requirement -> Test Case direction: rows are ordered like the backlog - Stack Rank ascending,
 * then requirement ID ascending (requirements without a Stack Rank go last, also by ID).
 * Targets within each requirement keep following the suite order.
 */
export function sortSourceTargetsMapByBacklog(
  sourceTargetsMap: Map<any, any[]>,
  rankById: Map<number, number>,
  ordinalByTestCaseId: Map<number, number>
): Map<any, any[]> {
  const compareIds = (a: any, b: any) => {
    const idA = Number(a?.id);
    const idB = Number(b?.id);
    if (Number.isNaN(idA) || Number.isNaN(idB)) return 0;
    return idA - idB;
  };
  const sortedEntries = [...sourceTargetsMap.entries()]
    .map(
      ([source, targets]) =>
        [
          source,
          [...(targets || [])].sort(
            (a, b) => ordinalOf(a?.id, ordinalByTestCaseId) - ordinalOf(b?.id, ordinalByTestCaseId)
          ),
        ] as [any, any[]]
    )
    .sort(([sourceA], [sourceB]) => {
      const rankA = backlogRankOf(sourceA?.id, rankById);
      const rankB = backlogRankOf(sourceB?.id, rankById);
      if (rankA !== rankB) {
        // Infinity - Infinity is NaN, so compare explicitly
        return rankA < rankB ? -1 : 1;
      }
      return compareIds(sourceA, sourceB);
    });

  return new Map(sortedEntries);
}
