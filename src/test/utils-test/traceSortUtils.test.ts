import {
  buildSuiteOrdinalIndex,
  sortSourceTargetsMapByTestCaseSuite,
  buildBacklogRankIndex,
  sortSourceTargetsMapByBacklog,
} from '../../utils/traceSortUtils';

describe('traceSortUtils', () => {
  describe('buildSuiteOrdinalIndex', () => {
    it('assigns increasing ordinals in DFS suite order across suites', () => {
      const suites = [
        { testCases: [{ id: 10 }, { id: 11 }] },
        { testCases: [{ id: 20 }] },
      ];

      const index = buildSuiteOrdinalIndex(suites);

      expect(index.get(10)).toBe(0);
      expect(index.get(11)).toBe(1);
      expect(index.get(20)).toBe(2);
    });

    it('first occurrence wins if a test case id repeats', () => {
      const suites = [{ testCases: [{ id: 5 }] }, { testCases: [{ id: 5 }] }];

      const index = buildSuiteOrdinalIndex(suites);

      expect(index.get(5)).toBe(0);
    });

    it('handles missing/empty suites and testCases gracefully', () => {
      expect(buildSuiteOrdinalIndex([]).size).toBe(0);
      expect(buildSuiteOrdinalIndex(undefined as any).size).toBe(0);
      expect(buildSuiteOrdinalIndex([{ testCases: undefined }] as any).size).toBe(0);
    });
  });

  describe('sortSourceTargetsMapByTestCaseSuite (test-req direction)', () => {
    it('orders source test cases by their suite ordinal', () => {
      const ordinalByTestCaseId = new Map([
        [200, 0],
        [100, 1],
      ]);
      const map = new Map<any, any[]>([
        [{ id: 100 }, [{ id: 1 }]],
        [{ id: 200 }, [{ id: 2 }]],
      ]);

      const sorted = sortSourceTargetsMapByTestCaseSuite(map, ordinalByTestCaseId);

      expect([...sorted.keys()].map((k) => k.id)).toEqual([200, 100]);
    });

    it('falls back to Infinity (sorts last) for test cases absent from the plan, preserving relative order among them', () => {
      const ordinalByTestCaseId = new Map([[100, 0]]);
      const map = new Map<any, any[]>([
        [{ id: 999 }, []],
        [{ id: 100 }, []],
        [{ id: 888 }, []],
      ]);

      const sorted = sortSourceTargetsMapByTestCaseSuite(map, ordinalByTestCaseId);

      expect([...sorted.keys()].map((k) => k.id)).toEqual([100, 999, 888]);
    });
  });

  describe('buildBacklogRankIndex', () => {
    it('reads Stack Rank, falling back to Backlog Priority, and skips missing values', () => {
      const index = buildBacklogRankIndex([
        { id: 1, fields: { 'Microsoft.VSTS.Common.StackRank': 2000 } },
        { id: 2, fields: { 'Microsoft.VSTS.Common.BacklogPriority': 5 } },
        { id: 3, fields: {} },
        { id: 4, fields: { 'Microsoft.VSTS.Common.StackRank': '1500.5' } },
        { id: 5, fields: { 'Microsoft.VSTS.Common.StackRank': null } },
      ]);

      expect(index.get(1)).toBe(2000);
      expect(index.get(2)).toBe(5);
      expect(index.get(4)).toBe(1500.5);
      expect(index.has(3)).toBe(false);
      expect(index.has(5)).toBe(false);
    });

    it('handles empty input', () => {
      expect(buildBacklogRankIndex(undefined as any).size).toBe(0);
    });
  });

  describe('sortSourceTargetsMapByBacklog (req-test direction)', () => {
    it('orders requirements by Stack Rank ascending, then ID ascending', () => {
      const rankById = new Map([
        [10, 300],
        [11, 100],
        [12, 100],
        [13, 200],
      ]);
      const map = new Map<any, any[]>([
        [{ id: 10 }, []],
        [{ id: 12 }, []],
        [{ id: 13 }, []],
        [{ id: 11 }, []],
      ]);

      const sorted = sortSourceTargetsMapByBacklog(map, rankById, new Map());

      expect([...sorted.keys()].map((k) => k.id)).toEqual([11, 12, 13, 10]);
    });

    it('puts requirements without a Stack Rank last, ordered by ID', () => {
      const rankById = new Map([[20, 50]]);
      const map = new Map<any, any[]>([
        [{ id: 31 }, []],
        [{ id: 20 }, []],
        [{ id: 30 }, []],
      ]);

      const sorted = sortSourceTargetsMapByBacklog(map, rankById, new Map());

      expect([...sorted.keys()].map((k) => k.id)).toEqual([20, 30, 31]);
    });

    it('keeps the linked test cases of each requirement in suite order', () => {
      const ordinalByTestCaseId = new Map([
        [10, 5],
        [20, 1],
      ]);
      const map = new Map<any, any[]>([[{ id: 1 }, [{ id: 10 }, { id: 20 }, { id: 999 }]]]);

      const sorted = sortSourceTargetsMapByBacklog(map, new Map([[1, 1]]), ordinalByTestCaseId);

      expect(sorted.get([...sorted.keys()][0])!.map((t) => t.id)).toEqual([20, 10, 999]);
    });

    it('does not let suite order influence the requirement order', () => {
      const ordinalByTestCaseId = new Map([
        [10, 0],
        [20, 9],
      ]);
      const rankById = new Map([
        [1, 2],
        [2, 1],
      ]);
      const map = new Map<any, any[]>([
        [{ id: 1 }, [{ id: 10 }]],
        [{ id: 2 }, [{ id: 20 }]],
      ]);

      const sorted = sortSourceTargetsMapByBacklog(map, rankById, ordinalByTestCaseId);

      expect([...sorted.keys()].map((k) => k.id)).toEqual([2, 1]);
    });
  });
});
