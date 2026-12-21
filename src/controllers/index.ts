import Skins from '@elisra-devops/docgen-skins';
import DgDataProviderAzureDevOps from '@elisra-devops/docgen-data-provider';
import TestDataFactory from '../factories/TestDataFactory';
import TraceDataFactory from '../factories/TraceDataFactory';
import RichTextDataFactory from '../factories/RichTextDataFactory';
import ChangeDataFactory from '../factories/ChangeDataFactory';
import ResultDataFactory from '../factories/ResultDataFactory';
import PullRequestDataFactory from '../factories/PullRequestDataFactory';
import logger from '../services/logger';
import { contentControl } from '../models/contentControl';
import * as fs from 'fs';
import * as Minio from 'minio';
import RequirementsDataFactory from '../factories/RequirementsDataFactory';
import CriticalRequirementsTableSkinAdapter from '../adapters/CriticalRequirementsTableSkinAdapter';
import VcrmTableSkinAdapter from '../adapters/VcrmTableSkinAdapter';
import CustomerCoverageTableSkinAdapter from '../adapters/CustomerCoverageTableSkinAdapter';
import HistoricalCompareDataSkinAdapter from '../adapters/HistoricalCompareDataSkinAdapter';
import AttachmentsDataFactory from '../factories/AttachmentsDataFactory';
import { formatLocalILShort } from '../services/adapterUtils';
import { buildGroupedHeader, COLOR_REQ_SYS, COLOR_TEST_SOFT } from '../utils/tablePresentation';
import { computeOutputSummary } from '../utils/outputSummary';
import type { SvdResolvedRange, SvdFunnel } from '../factories/ChangeDataFactory';
import { runContextStore } from '../services/runContext';
import { workItemLogContext } from '../utils/logContext';
import { normalizeRelatedItemsRequest } from '../utils/relatedItemsRequest';

let defaultStyles = {
  isBold: false,
  IsItalic: false,
  IsUnderline: false,
  Size: 12,
  Uri: null,
  Font: 'Arial',
  InsertLineBreak: false,
  InsertSpace: false,
};

const normalizeKey = (value: any) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

const normalizeOutcome = (value: any) => {
  const raw = String(value || '').trim();
  if (!raw) return 'Not Run';
  const normalized = raw.toLowerCase();
  if (normalized === 'unspecified') return 'Not Run';
  if (normalized === 'notapplicable' || normalized === 'not applicable') return 'Not Applicable';
  if (normalized === 'passed') return 'Passed';
  if (normalized === 'failed') return 'Failed';
  if (normalized === 'notrun' || normalized === 'not run') return 'Not Run';
  return raw;
};

const toCustomFieldKey = (referenceName: any) => {
  const parts = String(referenceName || '').split('.');
  const last = parts[parts.length - 1] || '';
  if (!last) return '';
  return last.charAt(0).toLowerCase() + last.slice(1);
};

const valueToString = (value: any) => {
  if (value == null) return '';
  if (typeof value === 'object') {
    if (value.displayName) return String(value.displayName);
    if (value.name) return String(value.name);
  }
  return String(value);
};

const readCustomField = (
  customFields: any,
  referenceName: string | undefined,
  fallbackLabels: string[] = [],
) => {
  if (!customFields || typeof customFields !== 'object') return '';
  if (referenceName) {
    const key = toCustomFieldKey(referenceName);
    if (key && Object.prototype.hasOwnProperty.call(customFields, key)) {
      const direct = customFields[key];
      if (direct !== undefined && direct !== null && String(direct).trim() !== '') {
        return valueToString(direct);
      }
    }
  }
  if (fallbackLabels.length === 0) return '';
  const fallbackSet = new Set(fallbackLabels.map(normalizeKey));
  for (const [key, value] of Object.entries(customFields)) {
    if (fallbackSet.has(normalizeKey(key))) {
      return valueToString(value);
    }
  }
  return '';
};

const extractRelNumber = (...suiteNames: any[]) => {
  const pattern = /(?:^|[^a-z0-9])rel\s*([0-9]+)/i;
  for (const name of suiteNames) {
    const match = pattern.exec(String(name || ''));
    if (match) return match[1];
  }
  return '';
};

const isMewpProject = (projectName: string | undefined) =>
  String(projectName || '')
    .trim()
    .toLowerCase() === 'mewp';

const toSuiteId = (value: any) => {
  if (value == null) return null;
  if (typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const numeric = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(numeric) ? numeric : null;
};

const toUniqueSuiteIds = (suiteIds: any[] | undefined) => {
  if (!Array.isArray(suiteIds)) return [];
  const normalizedIds = suiteIds
    .map((suiteId) => toSuiteId(suiteId))
    .filter((suiteId): suiteId is number => suiteId !== null);
  return Array.from(new Set(normalizedIds));
};

const shouldFlattenSingleSuite = (nonRecursiveTestSuiteIdList?: number[], testSuiteArray?: number[]) => {
  const selectedSuites = toUniqueSuiteIds(nonRecursiveTestSuiteIdList);
  if (selectedSuites.length > 0) return selectedSuites.length === 1;
  const expandedSuites = toUniqueSuiteIds(testSuiteArray);
  return expandedSuites.length === 1;
};

type MewpExternalFileRef = {
  url?: string;
  text?: string;
  name?: string;
  bucketName?: string;
  objectName?: string;
  sourceType?: 'mewpExternalIngestion' | 'generic';
};

type MewpStandaloneCoverageOptions = {
  externalBugsFile?: MewpExternalFileRef | null;
  externalL3L4File?: MewpExternalFileRef | null;
  mergeDuplicateRequirementCells?: boolean;
};

type MewpCoverageFlatPayload = {
  sheetName?: string;
  columnOrder?: string[];
  rows?: Array<Record<string, any>>;
};

type MewpInternalValidationFlatPayload = {
  sheetName?: string;
  columnOrder?: string[];
  rows?: Array<Record<string, any>>;
};

type MewpResultDataProvider = {
  getMewpL2CoverageFlatResults: (
    testPlanId: string,
    projectName: string,
    selectedSuiteIds?: number[],
    linkedQueryRequest?: any,
    options?: {
      externalBugsFile?: MewpExternalFileRef | null;
      externalL3L4File?: MewpExternalFileRef | null;
    },
  ) => Promise<MewpCoverageFlatPayload>;
  getMewpInternalValidationFlatResults: (
    testPlanId: string,
    projectName: string,
    selectedSuiteIds?: number[],
    linkedQueryRequest?: any,
    options?: {
      debugMode?: boolean;
    },
  ) => Promise<MewpInternalValidationFlatPayload>;
  validateMewpExternalFiles: (options?: {
    externalBugsFile?: MewpExternalFileRef | null;
    externalL3L4File?: MewpExternalFileRef | null;
  }) => Promise<any>;
};

//!ADD HANDLING OF DEFUALT STYLES
export default class DgContentControls {
  uri: string;
  PAT: string;
  jfrogToken?: string;
  teamProjectName: string;
  outputType;
  templatePath;
  dgDataProviderAzureDevOps: DgDataProviderAzureDevOps;
  skins: Skins;
  minioEndPoint: string;
  minioAccessKey: string;
  minioSecretKey: string;
  minioAttachmentData: any[];
  resolvedContextName: string;
  // What an SVD run resolved its range to, and how many items survived each stage (see ChangeDataFactory).
  resolvedRange?: SvdResolvedRange;
  funnel?: SvdFunnel;
  attachmentsBucketName: string;
  jsonFileBucketName: string;
  formattingSettings: any;

  constructor(
    uri,
    PAT,
    attachmentsBucketName,
    teamProjectName,
    outputType,
    templatePath,
    minioEndPoint,
    minioAccessKey,
    minioSecretKey,
    jfrogToken = undefined,
    formattingSettings = undefined,
  ) {
    this.uri = uri;
    this.PAT = PAT;
    this.attachmentsBucketName = attachmentsBucketName;
    this.teamProjectName = teamProjectName;
    this.outputType = outputType;
    this.templatePath = templatePath;
    this.minioEndPoint = minioEndPoint.replace(/^https?:\/\//, '');
    this.minioAccessKey = minioAccessKey;
    this.minioSecretKey = minioSecretKey;
    this.minioAttachmentData = [];
    this.resolvedContextName = '';
    this.jsonFileBucketName = 'content-controls';
    this.jfrogToken = jfrogToken;
    this.formattingSettings = formattingSettings;
  }

  async init() {
    logger.debug(`Initilizing DGContentControls`);
    //initilizing azureDevops connection
    this.dgDataProviderAzureDevOps = new DgDataProviderAzureDevOps(
      this.uri,
      this.PAT,
      undefined,
      this.jfrogToken,
    );
    this.skins = new Skins('json', this.templatePath);

    logger.debug(`Initilized`);
    return true;
  } //init

  async generateDocTemplate() {
    try {
      return this.skins.getDocumentSkin();
    } catch (error) {
      logger.error(`Error initlizing Skins:
      ${error.message})}`);
      throw error;
    }
  }

  async generateContentControl(contentControlOptions) {
    try {
      let contentControlData;
      switch (contentControlOptions.type) {
        case 'query':
          contentControlData = await this.addQueryBasedContent(
            contentControlOptions.data.queryId,
            contentControlOptions.title,
            contentControlOptions.data.skinType,
            contentControlOptions.headingLevel,
          );
          break;
        case 'test-description':
        case 'test-stp-description':
          {
            const isStpMode =
              contentControlOptions.type === 'test-stp-description' ||
              String(contentControlOptions.skin || '').toLowerCase() === 'test-stp';
            contentControlData = await this.generateTestDescriptionContent(contentControlOptions, isStpMode);
          }
          break;
        case 'trace-table':
          contentControlData = await this.addTraceTableContent(
            contentControlOptions.data.testPlanId,
            contentControlOptions.data.testSuiteArray,
            contentControlOptions.data.queryId,
            contentControlOptions.data.linkTypeFilterArray,
            contentControlOptions.title,
            contentControlOptions.headingLevel,
          );
          break;
        case 'test-result-test-group-summary-table':
          contentControlData = await this.addCombinedTestResults(
            contentControlOptions.data.testPlanId,
            contentControlOptions.data.testSuiteArray,
            contentControlOptions.headingLevel,
            contentControlOptions.data.stepExecution,
            contentControlOptions.data.stepAnalysis,
            contentControlOptions.data.includeConfigurations,
            contentControlOptions.data.includeHierarchy,
            contentControlOptions.data.openPCRsSelectionRequest,
            contentControlOptions.data.includeTestLog,
            contentControlOptions.data.includeHardCopyRun,
          );
          break;
        case 'testReporter':
          contentControlData = await this.addTestReporterContent(
            contentControlOptions.data.testPlanId,
            contentControlOptions.data.testSuiteArray,
            contentControlOptions.data.selectedFields,
            contentControlOptions.data.allowCrossTestPlan,
            contentControlOptions.data.enableRunTestCaseFilter,
            contentControlOptions.data.enableRunStepStatusFilter,
            contentControlOptions.data.allowGrouping,
            contentControlOptions.data.linkedQueryRequest,
            contentControlOptions.data.errorFilterMode,
            contentControlOptions.data.includeAllHistory,
            contentControlOptions.data.useLatestTestCaseProperties,
            contentControlOptions.data.includeMewpL2Coverage,
            contentControlOptions.data.includeInternalValidationReport,
          );
          break;
        case 'internalValidationReporter':
          contentControlData = await this.addMewpInternalValidationContent(
            contentControlOptions.data.testPlanId,
            contentControlOptions.data.testSuiteArray,
            contentControlOptions.data.linkedQueryRequest,
            !!contentControlOptions.data.debugMode,
          );
          break;
        case 'mewpStandaloneReporter':
          contentControlData = await this.addMewpStandaloneCoverageContent(
            contentControlOptions.data.testPlanId,
            contentControlOptions.data.testSuiteArray,
            contentControlOptions.data.linkedQueryRequest,
            {
              externalBugsFile: contentControlOptions.data.externalBugsFile,
              externalL3L4File: contentControlOptions.data.externalL3L4File,
              mergeDuplicateRequirementCells: !!contentControlOptions.data.mergeDuplicateRequirementCells,
            },
          );
          break;
        case 'change-description-table':
          contentControlData = await this.addChangeDescriptionTable(
            contentControlOptions.data.repoId,
            contentControlOptions.data.from,
            contentControlOptions.data.to,
            contentControlOptions.data.rangeType,
            contentControlOptions.data.linkTypeFilterArray,
            contentControlOptions.title,
            contentControlOptions.headingLevel,
            contentControlOptions.data.branchName,
            contentControlOptions.data.includePullRequests,
            contentControlOptions.data.includePullRequestWorkItems,
            contentControlOptions.data.includeChangeDescription,
            contentControlOptions.data.includeCommittedBy,
            contentControlOptions.data.systemOverviewQuery,
            contentControlOptions.data.attachmentWikiUrl,
            contentControlOptions.data.linkedWiOptions,
            contentControlOptions.data.workItemFilterOptions,
            contentControlOptions.data.requestedByBuild,
            contentControlOptions.data.includeUnlinkedCommits,
            contentControlOptions.data.replaceTaskWithParent,
            contentControlOptions.data.compareMode,
            {
              allowBaselineSvd: contentControlOptions.data.allowBaselineSvd,
              baselineChangeSource: contentControlOptions.data.baselineChangeSource,
            },
            {
              excludedRepoNames: contentControlOptions.data.excludedRepoNames,
            },
          );
          break;
        case 'pr-change-description-table':
          contentControlData = await this.addPullRequestDescriptionTable(
            contentControlOptions.data.repoId,
            contentControlOptions.data.prIds,
            contentControlOptions.data.linkTypeFilterArray,
            contentControlOptions.data.workItemFilterOptions,
            contentControlOptions.title,
            contentControlOptions.headingLevel,
          );
          break;
        case 'srs-document':
          contentControlData = await this.addSRSContent(
            contentControlOptions.data.queriesRequest,
            contentControlOptions.title,
            contentControlOptions.headingLevel,
            contentControlOptions.data.displayMode,
          );
          break;
        case 'sysrs-document':
          contentControlData = await this.addSysRSContent(
            contentControlOptions.data.queriesRequest,
            contentControlOptions.title,
            contentControlOptions.headingLevel,
          );
          break;
        case 'release-file-content-control':
          contentControlData = await this.addReleaseFileContentControl(
            contentControlOptions.title,
            contentControlOptions.data?.releaseFileName,
          );
          break;
        case 'historical-compare-report':
          contentControlData = await this.addHistoricalCompareReportContent(
            contentControlOptions.title,
            contentControlOptions.data,
            contentControlOptions.headingLevel || 1,
          );
          break;
      }
      const outputSummary = computeOutputSummary(contentControlData);
      let jsonLocalData = await this.writeToJson(contentControlData);
      let jsonData: any = await this.uploadToMinio(jsonLocalData, this.minioEndPoint, this.jsonFileBucketName);
      this.deleteFile(jsonLocalData);
      jsonData.outputSummary = this.funnel ? { ...outputSummary, funnel: this.funnel } : outputSummary;
      return jsonData;
    } catch (error) {
      logger.error(
        `Error initializing Skins${contentControlOptions.title ? ` for ${contentControlOptions.title}` : ''}`,
        error,
      );
      throw error;
    }
  }

  private async addReleaseFileContentControl(
    contentControlTitle: string,
    releaseFileName?: string,
  ): Promise<contentControl[]> {
    const safeReleaseFileName = String(releaseFileName || '').trim();
    const paragraphBaseStyles = {
      IsItalic: false,
      IsUnderline: false,
      Size: 10,
      Uri: null,
      Font: 'Arial',
      InsertLineBreak: false,
      InsertSpace: false,
    };
    const paragraphStyles = {
      ...paragraphBaseStyles,
      isBold: false,
    };
    const paragraphData = [
      {
        fields: [{ name: '', value: safeReleaseFileName }],
        Source: 0,
        level: 0,
      },
    ];
    const paragraphWordObjects = await this.skins.addNewContentToDocumentSkin(
      contentControlTitle,
      this.skins.SKIN_TYPE_PARAGRAPH,
      paragraphData,
      paragraphStyles,
      paragraphStyles,
      0,
    );

    return [
      {
        title: contentControlTitle,
        wordObjects: paragraphWordObjects || [],
      },
    ];
  }

  /**
   * Resolves the compare result for a Historical Query report. When the request already carries
   * an inline compareResult/rows (older frontend, or a caller that already has the data), it is
   * used as-is. Otherwise the request is expected to be "lean" (queryId + the two as-of
   * timestamps only) and the comparison is re-run here, so the browser -> api-gate ->
   * content-control payload no longer scales with the number of work items / diff size.
   */
  private async resolveHistoricalCompareResult(data: any): Promise<any> {
    const inlineCompareResult = data?.compareResult || (Array.isArray(data?.rows) ? data : null);
    if (inlineCompareResult && Array.isArray(inlineCompareResult.rows)) {
      return inlineCompareResult;
    }

    const queryId = data?.queryId || data?.compareResult?.queryId;
    const baselineAsOf = data?.baselineAsOf || data?.compareResult?.baseline?.asOf;
    const compareToAsOf = data?.compareToAsOf || data?.compareResult?.compareTo?.asOf;
    if (!queryId || !baselineAsOf || !compareToAsOf) {
      throw new Error(
        'Historical compare report requires either an inline compareResult or queryId + baselineAsOf + compareToAsOf',
      );
    }

    const ticketsDataProvider = await this.dgDataProviderAzureDevOps.getTicketsDataProvider();
    return ticketsDataProvider.CompareHistoricalQueryResults(
      queryId,
      this.teamProjectName,
      baselineAsOf,
      compareToAsOf,
    );
  }

  /**
   * Fetches the current work-item attachments (not revision-scoped - ADO keeps one attachment
   * list per work item, not one per revision) for every "Changed" row that carries a Steps
   * difference, so HistoricalCompareDataSkinAdapter can populate the Steps diff table's
   * Attachments column by matching each attachment's `[TestStep=<stepId>]` comment marker (the
   * same convention `TestDataFactory.ts` uses for STD reports). A fetch failure for one work
   * item is logged and skipped rather than failing the whole report.
   */
  private async fetchHistoricalStepsAttachments(compareResult: any): Promise<Map<string, any[]>> {
    const attachmentsByWorkItemId = new Map<string, any[]>();
    const rows = Array.isArray(compareResult?.rows) ? compareResult.rows : [];
    const rowsWithSteps = rows.filter(
      (row: any) =>
        String(row?.compareStatus || '').toLowerCase() === 'changed' &&
        Array.isArray(row?.differences) &&
        row.differences.some((diff: any) => diff?.field === 'Steps'),
    );
    for (const row of rowsWithSteps) {
      try {
        const attachmentsFactory = new AttachmentsDataFactory(
          this.teamProjectName,
          String(row.id),
          this.templatePath,
          this.dgDataProviderAzureDevOps,
        );
        const attachments = await attachmentsFactory.fetchWiAttachments(
          this.attachmentsBucketName,
          this.minioEndPoint,
          this.minioAccessKey,
          this.minioSecretKey,
          this.PAT,
        );
        attachmentsByWorkItemId.set(String(row.id), attachments || []);
        this.minioAttachmentData = this.minioAttachmentData.concat(
          (attachments || []).map((attachment: any) => ({
            attachmentMinioPath: attachment.attachmentMinioPath,
            minioFileName: attachment.minioFileName,
          })),
        );
      } catch (e: any) {
        logger.error(`Error fetching Steps attachments for work item ${row?.id}: ${e?.message || e}`);
      }
    }
    return attachmentsByWorkItemId;
  }

  private async addHistoricalCompareReportContent(
    contentControlTitle: string,
    data: any,
    headingLevel: number,
  ): Promise<contentControl[]> {
    const headerStyles = {
      ...defaultStyles,
      isBold: true,
      Size: 10,
      InsertLineBreak: false,
      InsertSpace: false,
    };
    const styles = {
      ...defaultStyles,
      isBold: false,
      Size: 10,
      InsertLineBreak: false,
      InsertSpace: false,
    };
    const compareResult = await this.resolveHistoricalCompareResult(data);
    const attachmentsByWorkItemId = await this.fetchHistoricalStepsAttachments(compareResult);
    const historicalCompareAdapter = new HistoricalCompareDataSkinAdapter(
      this.templatePath,
      this.teamProjectName,
      this.attachmentsBucketName,
      this.minioEndPoint,
      this.minioAccessKey,
      this.minioSecretKey,
      this.PAT,
      this.formattingSettings,
    );
    const cleanedCompareResult = await historicalCompareAdapter.adapt(compareResult, attachmentsByWorkItemId);
    this.minioAttachmentData = this.minioAttachmentData.concat(historicalCompareAdapter.attachmentMinioData);
    const normalizedPayload = {
      ...data,
      queryName: data?.queryName || cleanedCompareResult?.queryName || '',
      teamProjectName: data?.teamProjectName || this.teamProjectName,
      compareResult: cleanedCompareResult,
    };
    const timeMachineSkinType = (this.skins as any).SKIN_TYPE_TIME_MACHINE || 'time-machine-report';
    let wordObjects: any[] = [];
    try {
      wordObjects = await this.skins.addNewContentToDocumentSkin(
        contentControlTitle,
        timeMachineSkinType,
        normalizedPayload,
        headerStyles,
        styles,
        headingLevel,
      );
    } catch (error: any) {
      const message = String(error?.message || '');
      if (!/Unknown skinType/i.test(message)) {
        throw error;
      }
      logger.warn(
        `Skin type "${timeMachineSkinType}" is unavailable in the installed skins package. Falling back to paragraph/table composition.`,
      );
      wordObjects = await this.buildHistoricalCompareReportWithFallbackSkins(
        contentControlTitle,
        normalizedPayload,
        headerStyles,
        styles,
        headingLevel,
      );
    }
    return [
      {
        title: contentControlTitle,
        wordObjects: wordObjects || [],
      },
    ];
  }

  private formatHistoricalDate(value: any): string {
    if (!value) return '';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return String(value);
    const month = parsed.toLocaleString('en-US', { month: 'long' });
    const day = String(parsed.getDate()).padStart(2, '0');
    const year = parsed.getFullYear();
    const hours = String(parsed.getHours()).padStart(2, '0');
    const minutes = String(parsed.getMinutes()).padStart(2, '0');
    return `${month} ${day}, ${year} ${hours}:${minutes}`;
  }

  private toHistoricalText(value: any): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  private async buildHistoricalCompareReportWithFallbackSkins(
    contentControlTitle: string,
    payload: any,
    headerStyles: any,
    styles: any,
    headingLevel: number,
  ): Promise<any[]> {
    const compareResult = payload?.compareResult || {};
    const queryName = this.toHistoricalText(payload?.queryName || compareResult?.queryName || '');
    const teamProjectName = this.toHistoricalText(
      payload?.teamProjectName || compareResult?.teamProjectName || '',
    );
    const baselineRevision = this.toHistoricalText(compareResult?.baseline?.asOf || '');
    const compareToRevision = this.toHistoricalText(compareResult?.compareTo?.asOf || '');
    const rows = Array.isArray(compareResult?.rows) ? compareResult.rows : [];
    const changedRows = rows.filter((row) => String(row?.compareStatus || '').toLowerCase() === 'changed');
    const wordObjects: any[] = [];

    const appendParagraph = async (text: string, heading = 0, useTitleField = false, bold = false) => {
      const paragraphData = [
        {
          fields: [
            {
              name: useTitleField ? 'Title' : '',
              value: text,
            },
          ],
          Source: 0,
          level: 0,
        },
      ];
      const paragraphStyles = {
        ...styles,
        isBold: bold,
        InsertLineBreak: false,
        InsertSpace: false,
      };
      const result = await this.skins.addNewContentToDocumentSkin(
        contentControlTitle,
        this.skins.SKIN_TYPE_PARAGRAPH,
        paragraphData,
        paragraphStyles,
        paragraphStyles,
        heading,
      );
      if (Array.isArray(result)) {
        wordObjects.push(...result);
      }
    };

    const appendTable = async (tableRows: any[]) => {
      if (!Array.isArray(tableRows) || tableRows.length === 0) return;
      const result = await this.skins.addNewContentToDocumentSkin(
        contentControlTitle,
        this.skins.SKIN_TYPE_TABLE,
        tableRows,
        headerStyles,
        styles,
        0,
      );
      if (Array.isArray(result)) {
        wordObjects.push(...result);
      }
    };

    await appendParagraph('Difference', Math.max(1, headingLevel), true, true);
    await appendParagraph(`Project: ${teamProjectName || 'N/A'}`);
    if (queryName) {
      await appendParagraph(`Query: ${queryName}`);
    }

    await appendTable([
      {
        url: '',
        fields: [
          { name: 'Point', value: 'Baseline', width: '20%' },
          {
            name: 'Time',
            value: this.formatHistoricalDate(compareResult?.baseline?.asOf || ''),
            width: '50%',
          },
          {
            name: '# Sum of Work-Items',
            value: this.toHistoricalText(compareResult?.baseline?.total || 0),
            width: '30%',
          },
        ],
        Source: 0,
        level: 0,
      },
      {
        url: '',
        fields: [
          { name: 'Point', value: 'Compare to', width: '20%' },
          {
            name: 'Time',
            value: this.formatHistoricalDate(compareResult?.compareTo?.asOf || ''),
            width: '50%',
          },
          {
            name: '# Sum of Work-Items',
            value: this.toHistoricalText(compareResult?.compareTo?.total || 0),
            width: '30%',
          },
        ],
        Source: 0,
        level: 0,
      },
    ]);

    await appendParagraph('Summarize', Math.max(1, headingLevel + 2), true, true);
    await appendParagraph(
      `# Sum of Work-Items updated: ${this.toHistoricalText(compareResult?.summary?.updatedCount || 0)}`,
    );

    if (rows.length > 0) {
      await appendTable(
        rows.map((row) => ({
          url: row?.workItemUrl || '',
          fields: [
            { name: 'ID', value: this.toHistoricalText(row?.id), url: row?.workItemUrl || '', width: '9%' },
            { name: 'Work Item Type', value: this.toHistoricalText(row?.workItemType), width: '14%' },
            { name: 'Title', value: this.toHistoricalText(row?.title), width: '34%' },
            {
              name: 'Id Revision of Baseline',
              value: this.toHistoricalText(row?.baselineRevisionId),
              width: '14%',
            },
            {
              name: 'Id Revision of CompareTo',
              value: this.toHistoricalText(row?.compareToRevisionId),
              width: '14%',
            },
            { name: 'Compare Status', value: this.toHistoricalText(row?.compareStatus), width: '15%' },
          ],
          Source: Number(row?.id || 0),
          level: 0,
        })),
      );
    } else {
      await appendParagraph('No work-items were returned.');
    }

    await appendParagraph('2. Work Item Differences', Math.max(1, headingLevel + 2), true, true);
    if (changedRows.length === 0) {
      await appendParagraph('No work-items were marked as Changed between the selected date-times.');
      return wordObjects;
    }

    for (const row of changedRows) {
      const itemTitle =
        `${this.toHistoricalText(row?.workItemType)} ${this.toHistoricalText(row?.id)} Changed between version ${this.toHistoricalText(row?.baselineRevisionId || '')} and ${this.toHistoricalText(row?.compareToRevisionId || '')}`.trim();
      await appendParagraph(itemTitle, Math.max(1, headingLevel + 3), true, true);

      const differences = Array.isArray(row?.differences) ? row.differences : [];
      if (differences.length === 0) {
        await appendParagraph('No field differences found.');
        continue;
      }

      for (const diff of differences) {
        await appendParagraph(`${this.toHistoricalText(diff?.field)}:`, 0, false, true);
        if (Array.isArray(diff?.stepsTableRows) && diff.stepsTableRows.length > 0) {
          await appendTable(diff.stepsTableRows);
          continue;
        }
        await appendTable([
          {
            url: '',
            fields: [
              {
                name: 'Baseline',
                value:
                  this.toHistoricalText(diff?.baselineDisplay) ||
                  `${this.toHistoricalText(row?.baselineRevisionId || '')} ${this.toHistoricalText(diff?.baseline)}`.trim(),
                width: '50%',
              },
              {
                name: 'Compare to',
                value:
                  this.toHistoricalText(diff?.compareToDisplay) ||
                  `${this.toHistoricalText(row?.compareToRevisionId || '')} ${this.toHistoricalText(diff?.compareTo)}`.trim(),
                width: '50%',
              },
            ],
            Source: Number(row?.id || 0),
            level: 0,
          },
        ]);
      }
    }

    return wordObjects;
  }

  private normalizeFileToken(value: string): string {
    return String(value || '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  private async resolveSvdReleaseZipFileName(rangeType: string, toReleaseIdRaw: any): Promise<string> {
    if (
      String(rangeType || '')
        .trim()
        .toLowerCase() !== 'release'
    )
      return '';

    const toReleaseId = Number(toReleaseIdRaw);
    if (!Number.isFinite(toReleaseId) || toReleaseId <= 0) return '';

    try {
      const pipelinesDataProvider = await this.dgDataProviderAzureDevOps.getPipelinesDataProvider();
      const toRelease = await pipelinesDataProvider.GetReleaseByReleaseId(this.teamProjectName, toReleaseId);
      const releaseName = String(toRelease?.releaseDefinition?.name || '').trim();
      const releaseVersion = String(toRelease?.name || '').trim();
      if (!releaseName || !releaseVersion) return '';
      return `${this.normalizeFileToken(releaseName)}-${this.normalizeFileToken(releaseVersion)}.zip`;
    } catch (error: any) {
      logger.warn(`Failed resolving release zip file name: ${error?.message || error}`);
      return '';
    }
  }

  async addQueryBasedContent(
    queryId: string,
    contentControlTitle: string,
    skinType: string,
    headingLevel?: number,
    contentControl?: contentControl,
  ) {
    logger.debug(`running GetQueryResultById with params:
      queryId:${queryId}
      teamProjectName:${this.teamProjectName}`);
    let res: any;
    let ticketsDataProvider = await this.dgDataProviderAzureDevOps.getTicketsDataProvider();
    try {
      res = await ticketsDataProvider.GetQueryResultById(queryId, this.teamProjectName);
    } catch (error) {
      logger.error(`Error Quering Azure with query id :${queryId}`);
    }

    for (const wi of res) {
      for (const field of wi.fields) {
        if (field.name === 'Description' || field.name === 'Test Description:') {
          const i = res.indexOf(wi);
          const t = wi.fields.indexOf(field);
          let richTextFactory = new RichTextDataFactory(
            field.value || 'No description',
            this.templatePath,
            this.teamProjectName,
            this.attachmentsBucketName,
            this.minioEndPoint,
            this.minioAccessKey,
            this.minioSecretKey,
            this.PAT,
            false,
            workItemLogContext(wi.fields.find((f: any) => f?.name === 'ID')?.value),
          );
          const richText = await richTextFactory.factorizeRichTextData();
          // this.minioAttachmentData = this.minioAttachmentData.concat(richTextFactory.attachmentMinioData);
          res[i].fields[t].value = richText;
        }
      }
    }
    try {
      if (!contentControl) {
        contentControl = { title: contentControlTitle, wordObjects: [] };
      }
      logger.debug('addNewContentToDocumentSkin', { contentControlTitle, skinType, defaultStyles, headingLevel });
      let skins = await this.skins.addNewContentToDocumentSkin(
        contentControlTitle,
        skinType,
        res,
        undefined,
        defaultStyles,
        headingLevel,
      );
      skins.forEach((skin) => {
        contentControl.wordObjects.push(skin);
      });
      return contentControl;
    } catch (error) {
      logger.error(`Error adding content control: ${error}`);
      throw new Error(`Error adding content control: ${error.message}`);
    }
  }

  private async generateTestDescriptionContent(contentControlOptions: any, isStpMode: boolean) {
    const data = contentControlOptions?.data || {};
    const includeHardCopyRun = isStpMode ? false : data.includeHardCopyRun;
    return this.addTestDescriptionContent(
      data.testPlanId,
      data.testSuiteArray,
      contentControlOptions.title,
      contentControlOptions.headingLevel,
      data.includeAttachments,
      data.attachmentType,
      includeHardCopyRun,
      data.includeAttachmentContent,
      data.includeRequirements,
      data.includeCustomerId,
      normalizeRelatedItemsRequest(data),
      data.traceAnalysisRequest,
      data.nonRecursiveTestSuiteIdList,
      isStpMode,
    );
  }

  async addTestDescriptionContent(
    testPlanId: number,
    testSuiteArray: number[],
    contentControlTitle: string,
    headingLevel?: number,
    includeAttachments: boolean = true,
    attachmentType: string = 'asEmbedded',
    includeHardCopyRun: boolean = false,
    includeAttachmentContent: boolean = false,
    includeRequirements?: boolean,
    includeCustomerId?: boolean,
    relatedItemsRequest?: any,
    traceAnalysisRequest?: any,
    nonRecursiveTestSuiteIdList?: number[],
    isStpMode: boolean = false,
  ) {
    logger.debug(`fetching test data with params:
      testPlanId:${testPlanId}
      testSuiteArray:${testSuiteArray}
      teamProjectName:${this.teamProjectName}`);

    if (!testPlanId) {
      throw new Error('No plan has been selected');
    }

    if (testSuiteArray?.length === 0) {
      throw new Error('No test suites have been selected');
    }

    // Flattening is resolved automatically for both STD and STP by selected scope size.
    const effectiveFlatSuiteTestCases = shouldFlattenSingleSuite(nonRecursiveTestSuiteIdList, testSuiteArray);

    let testDataFactory: TestDataFactory;
    try {
      testDataFactory = new TestDataFactory(
        this.attachmentsBucketName,
        this.teamProjectName,
        testPlanId,
        testSuiteArray,
        includeAttachments,
        attachmentType,
        isStpMode ? false : includeHardCopyRun,
        includeAttachmentContent,
        'planOnly',
        includeRequirements,
        includeCustomerId,
        relatedItemsRequest,
        traceAnalysisRequest,
        false,
        this.dgDataProviderAzureDevOps,
        this.templatePath,
        this.minioEndPoint,
        this.minioAccessKey,
        this.minioSecretKey,
        this.PAT,
        undefined,
        this.formattingSettings,
        effectiveFlatSuiteTestCases,
        !isStpMode,
        isStpMode,
      );

      if (traceAnalysisRequest?.traceAnalysisMode === 'query') {
        await testDataFactory.fetchQueryResults();
      }

      if (relatedItemsRequest?.relatedItemsMode === 'query') {
        logger.debug('fetching related items results with params', { relatedItemsRequest });
        await testDataFactory.fetchRelatedItemsResults();
      }

      //init the adopted data
      await testDataFactory.fetchTestData(traceAnalysisRequest?.traceAnalysisMode === 'query');

      if (traceAnalysisRequest?.traceAnalysisMode === 'linkedRequirement') {
        await testDataFactory.fetchLinkedRequirementsTrace();
      }

      if (
        traceAnalysisRequest?.traceAnalysisMode === 'query' &&
        (traceAnalysisRequest?.sortBy?.['req-test'] === 'backlog' ||
          traceAnalysisRequest?.sortBy?.['req-test'] === 'suite' ||
          traceAnalysisRequest?.sortBy?.['test-req'] === 'suite')
      ) {
        await testDataFactory.applySuiteOrderSort();
      }
    } catch (error) {
      logger.error(`Error initializing test data factory ${error.message}`);
      if (!error.message.includes('Warning:')) {
        throw error;
      }
    }
    try {
      const contentControls: contentControl[] = [];

      logger.debug('addTestDescriptionContent', {
        contentControlTitle,
        skinType: this.skins.SKIN_TYPE_TEST_PLAN,
        defaultStyles,
        headingLevel,
      });

      const baseStyles = {
        IsItalic: false,
        IsUnderline: false,
        Size: 10,
        Uri: null,
        Font: 'Arial',
        InsertLineBreak: false,
        InsertSpace: false,
      };

      const headerStyles = {
        ...baseStyles,
        isBold: true, // Specific to header
      };

      const styles = {
        ...baseStyles,
        isBold: false, // Specific to regular styles
      };

      if (isStpMode) {
        await this.structureSuiteOverviewSkin(
          testDataFactory,
          headerStyles,
          styles,
          headingLevel,
          contentControls,
        );
      }

      let attachmentData = testDataFactory.getAttachmentMinioData();
      this.minioAttachmentData = this.minioAttachmentData.concat(attachmentData);
      let skins = await this.skins.addNewContentToDocumentSkin(
        contentControlTitle,
        this.skins.SKIN_TYPE_TEST_PLAN,
        testDataFactory.adoptedTestData,
        headerStyles,
        styles,
        isStpMode ? Number(headingLevel || 0) + 1 : headingLevel,
        includeAttachments,
      );
      const testDescCC = { title: contentControlTitle, wordObjects: [] };
      skins.forEach((skin) => {
        // Check if skin is of type 'paragraph' and contains the text 'Test Description:'
        if (skin.type === 'paragraph' && skin.runs.some((run) => run.text === 'Test Description:')) {
          return; // Skip this skin
        }
        testDescCC.wordObjects.push(skin);
      });
      contentControls.push(testDescCC);

      if (traceAnalysisRequest?.traceAnalysisMode && traceAnalysisRequest.traceAnalysisMode !== 'none') {
        await this.structureTraceSkins(testDataFactory, headerStyles, styles, headingLevel, contentControls);
      }

      return contentControls;
    } catch (error: any) {
      logger.error(`Error adding Test Description content ${error}`);
      throw error;
    }
  }

  private async structureSuiteOverviewSkin(
    testDataFactory: TestDataFactory,
    headerStyles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    styles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    headingLevel: number,
    contentControls: contentControl[],
  ) {
    const title = 'suite-description-content-control';
    const contentControlResults: contentControl = {
      title,
      wordObjects: [],
    };
    const suiteOverviewAdoptedData = await testDataFactory.getSuiteOverviewAdoptedData();
    const suiteOverviewSkins = await this.skins.addNewContentToDocumentSkin(
      title,
      this.skins.SKIN_TYPE_TABLE,
      suiteOverviewAdoptedData,
      headerStyles,
      styles,
      headingLevel,
    );

    suiteOverviewSkins.forEach((skin) => {
      contentControlResults.wordObjects.push(skin);
    });

    contentControls.push(contentControlResults);
  }

  private async structureOpenPcrSkins(
    resultDataFactory: ResultDataFactory,
    headerStyles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    styles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    headingLevel: number,
    contentControls: contentControl[],
  ) {
    try {
      const queryResultsConfig = [
        {
          data: resultDataFactory.adoptedQueryResults?.testToOpenPcrAdoptedData || {},
          title: 'test-cases-to-open-pcr-content-control',
          noDataMessage: 'No Test Case to Open PCR query result data',
        },
        {
          data: resultDataFactory.adoptedQueryResults?.OpenPcrToTestAdoptedData || undefined,
          title: 'open-pcr-to-test-cases-content-control',
          noDataMessage: 'No Open PCR to Test Case query result data',
        },
      ];

      for (const { data, title, noDataMessage } of queryResultsConfig) {
        data['errorMessage'] =
          !data['adoptedData'] || data['adoptedData'].length === 0 ? noDataMessage : null;

        const contentControlResults: contentControl = {
          title,
          wordObjects: [],
        };
        const queryResultSkins = await this.skins.addNewContentToDocumentSkin(
          title,
          this.skins.SKIN_TYPE_TRACE,
          data,
          headerStyles,
          styles,
          headingLevel,
        );

        queryResultSkins.forEach((skin) => {
          contentControlResults.wordObjects.push(skin);
        });

        contentControls.push(contentControlResults);
      }
    } catch (error) {
      logger.debug(`Error structuring trace skins: ${error.message}`);
      throw error;
    }
  }

  private async structureTraceSkins(
    testDataFactory: TestDataFactory,
    headerStyles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    styles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    headingLevel: number,
    contentControls: contentControl[],
  ) {
    try {
      const queryResultsConfig = [
        {
          data: testDataFactory.adoptedQueryResults?.reqTestAdoptedData || {},
          title: 'requirements-to-test-cases-content-control',
          noDataMessage: 'No Requirement - Test Case query result data',
        },
        {
          data: testDataFactory.adoptedQueryResults?.testReqAdoptedData || undefined,
          title: 'test-cases-to-requirements-content-control',
          noDataMessage: 'No Test Case - Requirement query result data',
        },
      ];

      for (const { data, title, noDataMessage } of queryResultsConfig) {
        data['errorMessage'] =
          !data['adoptedData'] || data['adoptedData'].length === 0 ? noDataMessage : null;

        const contentControlResults: contentControl = {
          title,
          wordObjects: [],
        };
        const queryResultSkins = await this.skins.addNewContentToDocumentSkin(
          title,
          this.skins.SKIN_TYPE_TRACE,
          data,
          headerStyles,
          styles,
          headingLevel,
        );

        queryResultSkins.forEach((skin) => {
          contentControlResults.wordObjects.push(skin);
        });

        contentControls.push(contentControlResults);
      }
    } catch (error) {
      logger.debug(`Error structuring trace skins: ${error.message}`);
      throw error;
    }
  }

  async addTraceTableContent(
    testPlanId: number,
    testSuiteArray: number[],
    queryId: string,
    linkTypeFilterArray: string[],
    contentControlTitle: string,
    headingLevel?: number,
    contentControl?: contentControl,
  ) {
    let traceFactory;
    logger.debug('fetching data with params', {
      testPlanId,
      testSuiteArray,
      queryId,
      filterArray: linkTypeFilterArray,
      teamProjectName: this.teamProjectName,
    });
    try {
      traceFactory = new TraceDataFactory(
        this.teamProjectName,
        testPlanId,
        testSuiteArray,
        queryId,
        linkTypeFilterArray,
        this.dgDataProviderAzureDevOps,
      );
      await traceFactory.fetchData();
    } catch (error) {
      logger.error(`Error initializing trace data factory: ${error.message}`);
      throw error;
    }
    try {
      if (!contentControl) {
        contentControl = { title: contentControlTitle, wordObjects: [] };
      }
      logger.debug('addNewContentToDocumentSkin', {
        contentControlTitle,
        skinType: this.skins.SKIN_TYPE_TEST_PLAN,
        defaultStyles,
        headingLevel,
      });
      let skins = await this.skins.addNewContentToDocumentSkin(
        contentControlTitle,
        this.skins.SKIN_TYPE_TABLE,
        traceFactory.adoptedData,
        undefined,
        defaultStyles,
        headingLevel,
      );
      skins.forEach((skin) => {
        contentControl.wordObjects.push(skin);
      });
      return contentControl;
    } catch (error) {
      logger.error(`Error adding Trace Table: ${error.message}`);
      throw new Error(`Error adding content control: ${error}`);
    }
  }

  async addCombinedTestResults(
    testPlanId: number,
    testSuiteArray: number[],
    headingLevel?: number,
    stepExecution?: any,
    stepAnalysis?: any,
    includeConfigurations: boolean = false,
    includeHierarchy: boolean = false,
    openPCRsSelectionRequest: any = undefined,
    includeTestLog: boolean = false,
    includeHardCopyRun: boolean = false,
  ) {
    let resultDataFactory: ResultDataFactory;
    let testDataFactory: TestDataFactory;
    try {
      if (!testPlanId) {
        throw new Error('No plan has been selected');
      }

      if (testSuiteArray?.length === 0) {
        throw new Error('No test suites have been selected');
      }

      if (!this.teamProjectName) {
        throw new Error('Project name is not defined');
      }
      logger.debug('fetching data with params', {
        testPlanId,
        testSuiteArray,
        teamProjectName: this.teamProjectName,
        openPCRsSelectionRequest,
      });

      //Run the result data factory
      resultDataFactory = new ResultDataFactory(
        this.attachmentsBucketName,
        this.teamProjectName,
        testPlanId,
        testSuiteArray,
        stepExecution,
        stepAnalysis,
        includeConfigurations,
        includeHierarchy,
        openPCRsSelectionRequest,
        includeTestLog,
        this.dgDataProviderAzureDevOps,
        this.templatePath,
        this.minioEndPoint,
        this.minioAccessKey,
        this.minioSecretKey,
        this.PAT,
        includeHardCopyRun,
        this.formattingSettings,
      );

      if (openPCRsSelectionRequest?.openPcrMode === 'query') {
        await resultDataFactory.fetchQueryResultsForOpenPCR();
      }

      await resultDataFactory.fetchGetCombinedResultsSummary();

      if (openPCRsSelectionRequest?.openPcrMode === 'linked') {
        await resultDataFactory.fetchLinkedOpenPcrTrace();
      }

      //TODO: add support for the linked openPCR
    } catch (error) {
      logger.error(`Error initializing result data factory: ${error.message}`);
      throw error;
    }
    try {
      const contentControls: contentControl[] = [];
      logger.debug('result content control config', {
        skinType: this.skins.SKIN_TYPE_TABLE,
        defaultStyles,
        headingLevel,
      });

      let adoptedDataArray = resultDataFactory.getAdoptedResultData();
      let stepExecutionObject = adoptedDataArray.find(
        (item) => item.contentControl === 'appendix-b-content-control',
      );

      const filteredAdoptedDataArray = adoptedDataArray.filter(
        (item) => item.contentControl !== 'appendix-b-content-control',
      );
      const baseStyles = {
        IsItalic: false,
        IsUnderline: false,
        Size: 10,
        Uri: null,
        Font: 'Arial',
        InsertLineBreak: false,
        InsertSpace: false,
      };

      const headerStyles = {
        ...baseStyles,
        isBold: true, // Specific to header
      };

      const styles = {
        ...baseStyles,
        isBold: false, // Specific to regular styles
      };
      this.minioAttachmentData = this.minioAttachmentData.concat(resultDataFactory.getAttachmentsMinioData());
      let skins = await Promise.all(
        filteredAdoptedDataArray.map(async (element) => {
          const skin = await this.skins.addNewContentToDocumentSkin(
            element.contentControl,
            this.skins.SKIN_TYPE_TABLE_STR,
            element.data,
            headerStyles,
            styles,
            headingLevel,
            //Attachments
            undefined,
            element.insertPageBreak,
          );

          return { contentControlTitle: element.contentControl, skin };
        }),
      );

      const flatSkins = skins.flat();

      flatSkins.forEach((skinItem) => {
        const { contentControlTitle: title, skin } = skinItem;
        const contentControl = { title, wordObjects: skin };
        contentControls.push(contentControl);
      });

      if (openPCRsSelectionRequest.openPcrMode !== 'none') {
        await this.structureOpenPcrSkins(
          resultDataFactory,
          headerStyles,
          styles,
          headingLevel,
          contentControls,
        );
      }

      if (stepExecution?.isEnabled) {
        try {
          //test data factory
          testDataFactory = new TestDataFactory(
            this.attachmentsBucketName,
            this.teamProjectName,
            testPlanId,
            testSuiteArray,
            stepExecution?.generateAttachments.isEnabled,
            stepExecution?.generateAttachments.attachmentType,
            includeHardCopyRun,
            stepExecution?.generateAttachments.includeAttachmentContent,
            stepExecution?.generateAttachments.runAttachmentMode,
            stepExecution?.generateRequirements.isEnabled,
            false,
            stepExecution?.generateRequirements.includeCustomerId,
            stepExecution?.generateRequirements,
            false,
            this.dgDataProviderAzureDevOps,
            this.templatePath,
            this.minioEndPoint,
            this.minioAccessKey,
            this.minioSecretKey,
            this.PAT,
            stepExecutionObject.data,
            this.formattingSettings,
            stepExecution?.flatSuiteTestCases,
          );

          if (stepExecution?.generateRequirements?.requirementInclusionMode === 'query') {
            await testDataFactory.fetchQueryResults();
          }

          await testDataFactory.fetchTestData(
            stepExecution?.generateRequirements?.requirementInclusionMode === 'query',
          );

          if (stepExecution?.generateRequirements?.requirementInclusionMode === 'linkedRequirement') {
            await testDataFactory.fetchLinkedRequirementsTrace();
          }

          let attachmentTestData = testDataFactory.getAttachmentMinioData();
          this.minioAttachmentData = this.minioAttachmentData.concat(attachmentTestData);
          let skins = await this.skins.addNewContentToDocumentSkin(
            stepExecutionObject.contentControl,
            this.skins.SKIN_TYPE_TEST_PLAN,
            testDataFactory.adoptedTestData,
            headerStyles,
            styles,
            headingLevel,
            stepExecution?.generateAttachments.isEnabled,
            undefined,
            true,
          );

          const wordObjects: any[] = [];

          skins.forEach((skin) => {
            // Check if skin is of type 'paragraph' and contains the text 'Test Description:'
            if (skin.type === 'paragraph' && skin.runs.some((run) => run.text === 'Test Description:')) {
              return; // Skip this skin
            }
            wordObjects.push(skin);
          });
          contentControls.push({ title: stepExecutionObject.contentControl, wordObjects });
        } catch (error) {
          logger.error(`Error fetching STR Data: ${error.message}`);
          throw error;
        }
      }
      return contentControls;
    } catch (error) {
      logger.error(`Error adding Combined Test results skins for STR ${error.message}`);
      throw error;
    }
  }

  async addTestReporterContent(
    testPlanId: number,
    testSuiteArray: number[],
    selectedFields: string[],
    allowCrossTestPlan: boolean,
    enableRunTestCaseFilter: boolean,
    enableRunStepStatusFilter: boolean,
    allowGrouping?: boolean,
    linkedQueryRequest?: any,
    errorFilterMode?: string,
    includeAllHistory?: boolean,
    useLatestTestCaseProperties?: boolean,
    includeMewpL2Coverage?: boolean,
    includeInternalValidationReport?: boolean,
  ) {
    let resultDataFactory: ResultDataFactory;

    try {
      if (!testPlanId) {
        throw new Error('No plan has been selected');
      }

      if (testSuiteArray?.length === 0) {
        throw new Error('No test suites have been selected');
      }

      if (!this.teamProjectName) {
        throw new Error('Project name is not defined');
      }

      logger.debug('fetching data with params', {
        testPlanId,
        testSuiteArray,
        teamProjectName: this.teamProjectName,
        selectedFields,
        linkedQueryRequest,
      });

      //Run the result data factory
      resultDataFactory = new ResultDataFactory(
        this.attachmentsBucketName,
        this.teamProjectName,
        testPlanId,
        testSuiteArray,
        undefined,
        undefined,
        false,
        false,
        false,
        false,
        this.dgDataProviderAzureDevOps,
        this.templatePath,
        this.minioEndPoint,
        this.minioAccessKey,
        this.minioSecretKey,
        this.PAT,
        false,
        this.formattingSettings,
      );

      await resultDataFactory.fetchTestReporterResults(
        selectedFields,
        allowCrossTestPlan,
        enableRunTestCaseFilter,
        enableRunStepStatusFilter,
        linkedQueryRequest,
        errorFilterMode,
        includeAllHistory,
        useLatestTestCaseProperties,
      );
    } catch (error) {
      logger.error(`Error initializing result data factory: ${error.message}`);
      throw error;
    }

    try {
      const contentControls: contentControl[] = [];
      logger.debug('result content control config', { skinType: this.skins.SKIN_TYPE_TABLE });
      let adoptedDataArray = resultDataFactory.getAdoptedResultData();
      const baseStyles = {
        IsItalic: false,
        IsUnderline: false,
        Size: 10,
        Uri: null,
        Font: 'Arial',
        InsertLineBreak: false,
        InsertSpace: false,
      };

      const headerStyles = {
        ...baseStyles,
        isBold: true, // Specific to header
      };

      const styles = {
        ...baseStyles,
        isBold: false, // Specific to regular styles
      };
      //this.minioAttachmentData = this.minioAttachmentData.concat(resultDataFactory.getAttachmentsMinioData());
      let skins = await Promise.all(
        adoptedDataArray.map(async (element) => {
          const skin = await this.skins.addNewContentToDocumentSkin(
            element.customName,
            this.skins.SKIN_TYPE_TEST_REPORTER,
            element.data,
            headerStyles,
            styles,
          );

          return { contentControlTitle: element.contentControl, skin };
        }),
      );

      skins.forEach((skinItem) => {
        const { contentControlTitle: title, skin } = skinItem;
        const contentControl = { title, wordObjects: skin, allowGrouping: allowGrouping };
        contentControls.push(contentControl);
      });

      await this.addMewpL2CoverageSheetIfNeeded(
        contentControls,
        testPlanId,
        testSuiteArray,
        includeMewpL2Coverage,
        linkedQueryRequest,
      );

      return contentControls;
    } catch (error) {
      logger.error(`Error adding Test Reporter content ${error}`);
      throw error;
    }
  }

  async addTestReporterFlatContent(
    testPlanId: number,
    testSuiteArray: number[] | undefined,
    selectedFields: string[] = [],
    flatFieldMap: Record<string, string> | undefined,
    includeAllHistory: boolean = false,
  ) {
    try {
      if (!testPlanId) {
        throw new Error('No plan has been selected');
      }

      if (!this.teamProjectName) {
        throw new Error('Project name is not defined');
      }

      const resultDataProvider = await this.dgDataProviderAzureDevOps.getResultDataProvider();
      const suiteIds =
        Array.isArray(testSuiteArray) && testSuiteArray.length > 0 ? testSuiteArray : undefined;

      const flatResults = await (resultDataProvider as any).getTestReporterFlatResults(
        String(testPlanId),
        this.teamProjectName,
        suiteIds,
        selectedFields,
        includeAllHistory,
      );

      const loadingData = formatLocalILShort(new Date());
      const planName = flatResults?.planName || `Test Plan ${testPlanId}`;
      const rows = Array.isArray(flatResults?.rows) ? flatResults.rows : [];

      const mappedRows = rows.map((row: any) => {
        const customFields = row?.customFields || {};
        const suiteName = row?.suiteName || '';
        const numberRel = extractRelNumber(suiteName, row?.parentSuiteName, row?.suitePath);

        const subSystem = readCustomField(customFields, flatFieldMap?.SubSystem, [
          'subsystem',
          'sub system',
          'sub_system',
        ]);
        const assignedTo = readCustomField(customFields, flatFieldMap?.['Assigned To Test'], [
          'assigned to test',
          'assigned to',
        ]);
        const testCaseState = readCustomField(customFields, flatFieldMap?.['testCase.State'], [
          'state',
          'testcase state',
        ]);

        const resultsOutcome = normalizeOutcome(row?.pointOutcome);
        const runStatsOutcome = normalizeOutcome(row?.runStatsOutcome ?? row?.pointOutcome);
        const hasStepData =
          String(row?.stepStepIdentifier ?? '').trim() !== '' || String(row?.stepOutcome ?? '').trim() !== '';
        const stepOutcome = hasStepData ? normalizeOutcome(row?.stepOutcome) : '';
        const rawRunDate = row?.runDateCompleted || row?.executionDate;
        const isZeroDate =
          typeof rawRunDate === 'string' &&
          (/^0000-00-00/i.test(rawRunDate) || /^0001-01-01/i.test(rawRunDate));
        const runDateCompleted = isZeroDate ? '' : formatLocalILShort(rawRunDate);

        return {
          PlanID: row?.planId ?? flatResults?.planId ?? '',
          PlanName: row?.planName ?? planName,
          'Suites.parentSuite.name': row?.parentSuiteName ?? '',
          'Suites.parentSuite.ID': row?.parentSuiteId ?? '',
          'Suites.name': suiteName,
          'Suites.id': row?.suiteId ?? '',
          'Steps.Steps.outcome': stepOutcome,
          'Steps.Steps.stepIdentifier': row?.stepStepIdentifier ?? '',
          SubSystem: subSystem,
          'TestCase.id': row?.testCaseId ?? '',
          'TestCase.name': row?.testCaseName ?? '',
          'testCase.State': testCaseState,
          ResultsOutcome: resultsOutcome,
          'TestCaseResults.RunDateCompleted': runDateCompleted,
          'TestCaseResults.RunStats.outcome': runStatsOutcome,
          'TestCaseResults.testRunId': row?.testRunId ?? '',
          'TestCaseResults.testPointId': row?.testPointId ?? '',
          'Assigned To Test': assignedTo,
          tester: row?.tester ?? '',
          'Number Rel': numberRel,
          'Loading Data': loadingData,
        };
      });

      return {
        title: 'test-reporter-flat-content-control',
        wordObjects: [
          {
            type: 'FlatTestReporter',
            testPlanName: planName,
            rows: mappedRows,
          },
        ],
        allowGrouping: false,
      };
    } catch (error) {
      logger.error(`Error adding flat Test Reporter content ${error.message}`);
      throw error;
    }
  }

  private async getMewpResultDataProvider(): Promise<MewpResultDataProvider> {
    const resultDataProvider = await this.dgDataProviderAzureDevOps.getResultDataProvider();
    return resultDataProvider as unknown as MewpResultDataProvider;
  }

  private async addMewpL2CoverageSheetIfNeeded(
    contentControls: contentControl[],
    testPlanId: number,
    testSuiteArray: number[],
    includeMewpL2Coverage: boolean = true,
    linkedQueryRequest?: any,
  ) {
    if (!isMewpProject(this.teamProjectName) || !includeMewpL2Coverage) return;

    try {
      const resultDataProvider = await this.getMewpResultDataProvider();
      const mewpCoverage = await resultDataProvider.getMewpL2CoverageFlatResults(
        String(testPlanId),
        this.teamProjectName,
        testSuiteArray,
        linkedQueryRequest,
      );

      const rows = Array.isArray(mewpCoverage?.rows) ? mewpCoverage.rows : [];
      const columnOrder = Array.isArray(mewpCoverage?.columnOrder) ? mewpCoverage.columnOrder : [];
      const sheetName =
        String(mewpCoverage?.sheetName || '').trim() || `MEWP L2 Coverage - Plan ${String(testPlanId)}`;

      contentControls.push({
        title: 'mewp-l2-coverage-content-control',
        wordObjects: [
          {
            type: 'MewpCoverageReporter',
            testPlanName: sheetName,
            columnOrder,
            rows,
          },
        ],
        allowGrouping: false,
      } as any);
    } catch (error) {
      logger.error(`Error adding MEWP L2 coverage sheet ${(error as any)?.message || error}`);
    }
  }

  async addMewpInternalValidationContent(
    testPlanId: number,
    testSuiteArray: number[],
    linkedQueryRequest?: any,
    debugMode: boolean = false,
  ) {
    try {
      if (!testPlanId) {
        throw new Error('No plan has been selected');
      }
      if (!isMewpProject(this.teamProjectName)) {
        throw new Error('Internal Validation report is supported only for MEWP project');
      }

      const latestRelSuiteIds = await this.resolveLatestRelSuiteScopeIds(testPlanId);
      const resultDataProvider = await this.getMewpResultDataProvider();
      const validationData = await resultDataProvider.getMewpInternalValidationFlatResults(
        String(testPlanId),
        this.teamProjectName,
        latestRelSuiteIds,
        linkedQueryRequest,
        {
          debugMode,
        },
      );
      const rows = Array.isArray(validationData?.rows) ? validationData.rows : [];
      const columnOrder = Array.isArray(validationData?.columnOrder) ? validationData.columnOrder : [];
      const sheetName =
        String(validationData?.sheetName || '').trim() ||
        `MEWP Internal Validation - Plan ${String(testPlanId)}`;

      return {
        title: 'mewp-internal-validation-content-control',
        wordObjects: [
          {
            type: 'InternalValidationReporter',
            testPlanName: sheetName,
            columnOrder,
            rows,
          },
        ],
        allowGrouping: false,
      };
    } catch (error) {
      logger.error(`Error adding MEWP Internal Validation content ${(error as any)?.message || error}`);
      throw error;
    }
  }

  private async resolveLatestRelSuiteScopeIds(testPlanId: number): Promise<number[]> {
    const testDataProvider = await this.dgDataProviderAzureDevOps.getTestDataProvider();
    const suitesPayload = await testDataProvider.GetTestSuitesForPlan(
      this.teamProjectName,
      String(testPlanId),
    );
    const suitesRaw = Array.isArray(suitesPayload?.testSuites)
      ? suitesPayload.testSuites
      : Array.isArray(suitesPayload)
        ? suitesPayload
        : [];
    const suites = suitesRaw
      .map((suite: any) => ({
        id: Number(suite?.id),
        parentSuiteId: Number(suite?.parentSuiteId ?? suite?.parentSuite?.id ?? 0),
        name: String(suite?.title || suite?.name || ''),
      }))
      .filter((suite: any) => Number.isFinite(suite.id) && suite.id > 0);

    if (suites.length === 0) {
      const noSuitesError: any = new Error(`No test suites for plan id ${testPlanId} were found`);
      noSuitesError.statusCode = 422;
      noSuitesError.code = 'MEWP_LATEST_REL_SUITE_NOT_FOUND';
      throw noSuitesError;
    }

    const suiteById = new Map<number, { id: number; parentSuiteId: number; name: string }>();
    suites.forEach((suite: any) => suiteById.set(suite.id, suite));

    const findRelRoot = (startSuiteId: number): { relRootId: number; relNumber: number } | null => {
      const visited = new Set<number>();
      let currentId = startSuiteId;
      while (Number.isFinite(currentId) && currentId > 0 && !visited.has(currentId)) {
        visited.add(currentId);
        const suite = suiteById.get(currentId);
        if (!suite) break;
        const relToken = extractRelNumber(suite.name);
        if (!relToken) {
          currentId = Number(suite.parentSuiteId || 0);
          continue;
        }
        const relNumber = Number(relToken);
        if (Number.isFinite(relNumber)) {
          return {
            relRootId: suite.id,
            relNumber,
          };
        }
        currentId = Number(suite.parentSuiteId || 0);
      }
      return null;
    };

    const relRoots = new Map<number, { relNumber: number; depth: number }>();
    const resolveDepth = (suiteId: number): number => {
      let depth = 0;
      let cursorId = suiteId;
      const visited = new Set<number>();
      while (Number.isFinite(cursorId) && cursorId > 0 && !visited.has(cursorId)) {
        visited.add(cursorId);
        const cursor = suiteById.get(cursorId);
        if (!cursor) break;
        depth += 1;
        cursorId = Number(cursor.parentSuiteId || 0);
      }
      return depth;
    };

    for (const suite of suites) {
      const relRoot = findRelRoot(suite.id);
      if (!relRoot) continue;
      if (!relRoots.has(relRoot.relRootId)) {
        relRoots.set(relRoot.relRootId, {
          relNumber: relRoot.relNumber,
          depth: resolveDepth(relRoot.relRootId),
        });
      }
    }

    const sortedRelRoots = [...relRoots.entries()].sort((a, b) => {
      const [aRootId, aMeta] = a;
      const [bRootId, bMeta] = b;
      if (aMeta.relNumber !== bMeta.relNumber) return bMeta.relNumber - aMeta.relNumber;
      if (aMeta.depth !== bMeta.depth) return aMeta.depth - bMeta.depth;
      return aRootId - bRootId;
    });

    if (sortedRelRoots.length === 0) {
      const noRelError: any = new Error(`Could not resolve latest Rel suite for test plan id ${testPlanId}.`);
      noRelError.statusCode = 422;
      noRelError.code = 'MEWP_LATEST_REL_SUITE_NOT_FOUND';
      throw noRelError;
    }

    const latestRelRootId = sortedRelRoots[0][0];
    const selectedIds = new Set<number>();

    const hasAncestor = (suiteId: number, ancestorId: number): boolean => {
      let cursorId = suiteId;
      const visited = new Set<number>();
      while (Number.isFinite(cursorId) && cursorId > 0 && !visited.has(cursorId)) {
        if (cursorId === ancestorId) return true;
        visited.add(cursorId);
        const cursor = suiteById.get(cursorId);
        if (!cursor) break;
        cursorId = Number(cursor.parentSuiteId || 0);
      }
      return false;
    };

    for (const suite of suites) {
      if (hasAncestor(suite.id, latestRelRootId)) {
        selectedIds.add(suite.id);
      }
    }

    if (selectedIds.size === 0) {
      const unresolvedError: any = new Error(
        `Could not resolve suite scope for latest Rel in test plan id ${testPlanId}.`,
      );
      unresolvedError.statusCode = 422;
      unresolvedError.code = 'MEWP_LATEST_REL_SUITE_NOT_FOUND';
      throw unresolvedError;
    }

    const resolvedIds = [...selectedIds].sort((a, b) => a - b);
    logger.info(
      `MEWP internal validation latest Rel scope: planId=${testPlanId} relRootSuiteId=${latestRelRootId} selectedSuites=${resolvedIds.length}`,
    );
    return resolvedIds;
  }

  async addMewpStandaloneCoverageContent(
    testPlanId: number,
    testSuiteArray: number[],
    linkedQueryRequest?: any,
    options?: MewpStandaloneCoverageOptions,
  ) {
    try {
      if (!testPlanId) {
        throw new Error('No plan has been selected');
      }
      if (!testSuiteArray?.length) {
        throw new Error('No test suites have been selected');
      }
      if (!isMewpProject(this.teamProjectName)) {
        throw new Error('MEWP standalone coverage is supported only for MEWP project');
      }

      const resultDataProvider = await this.getMewpResultDataProvider();
      const mewpCoverage = await resultDataProvider.getMewpL2CoverageFlatResults(
        String(testPlanId),
        this.teamProjectName,
        testSuiteArray,
        linkedQueryRequest,
        {
          externalBugsFile: options?.externalBugsFile,
          externalL3L4File: options?.externalL3L4File,
        },
      );

      const rows = Array.isArray(mewpCoverage?.rows) ? mewpCoverage.rows : [];
      const columnOrder = Array.isArray(mewpCoverage?.columnOrder) ? mewpCoverage.columnOrder : [];
      const sheetName =
        String(mewpCoverage?.sheetName || '').trim() || `MEWP L2 Coverage - Plan ${String(testPlanId)}`;

      return {
        title: 'mewp-l2-implementation-content-control',
        wordObjects: [
          {
            type: 'MewpCoverageReporter',
            testPlanName: sheetName,
            columnOrder,
            rows,
            mergeDuplicateRequirementCells: !!options?.mergeDuplicateRequirementCells,
          },
        ],
        allowGrouping: false,
      };
    } catch (error) {
      logger.error(`Error adding MEWP standalone coverage content ${(error as any)?.message || error}`);
      throw error;
    }
  }

  async validateMewpExternalFiles(options?: {
    externalBugsFile?: MewpExternalFileRef | null;
    externalL3L4File?: MewpExternalFileRef | null;
  }) {
    try {
      if (!isMewpProject(this.teamProjectName)) {
        throw new Error('MEWP external ingestion validation is supported only for MEWP project');
      }
      const resultDataProvider = await this.getMewpResultDataProvider();
      return await resultDataProvider.validateMewpExternalFiles({
        externalBugsFile: options?.externalBugsFile,
        externalL3L4File: options?.externalL3L4File,
      });
    } catch (error) {
      logger.error(`Error validating MEWP external files ${(error as any)?.message || error}`);
      throw error;
    }
  }

  async generateTestReporterFlatContent(contentControlOptions: any) {
    try {
      const data = contentControlOptions?.data || {};
      const contentControlData = await this.addTestReporterFlatContent(
        data.testPlanId,
        data.testSuiteArray,
        data.selectedFields,
        data.flatFieldMap,
        data.includeAllHistory,
      );
      let jsonLocalData = await this.writeToJson(contentControlData);
      let jsonData = await this.uploadToMinio(jsonLocalData, this.minioEndPoint, this.jsonFileBucketName);
      this.deleteFile(jsonLocalData);
      return jsonData;
    } catch (error) {
      logger.error(`Error generating flat Test Reporter content ${error.message}`);
      throw error;
    }
  }

  //Test Group Summary

  async addChangeDescriptionTable(
    repoId: string,
    // Can be a string or a number or a GitObject
    from: any,
    // Can be a string or a number or a GitObject
    to: any,
    rangeType: string,
    linkTypeFilterArray: string[],
    contentControlTitle: string,
    headingLevel?: number,
    branchName?: string,
    includePullRequests?: boolean,
    includePullRequestWorkItems?: boolean,
    includeChangeDescription: boolean = false,
    includeCommittedBy: boolean = false,
    systemOverviewQuery: any = null,
    attachmentWikiUrl: string = '',
    linkedWiOptions: any = null,
    workItemFilterOptions: any = null,
    requestedByBuild: boolean = false,
    includeUnlinkedCommits: boolean = false,
    replaceTaskWithParent: boolean = false,
    compareMode: 'consecutive' | 'allPairs' = 'consecutive',
    baselineOptions: any = undefined,
    changeFilterOptions: any = undefined,
  ) {
    let adoptedChangesData;
    let changeDataFactory: ChangeDataFactory;
    logger.debug('fetching data with params', {
      repoId,
      from,
      to,
      rangeType,
      linkTypeFilterArray,
      teamProjectName: this.teamProjectName,
      branchName,
      includePullRequests,
      includePullRequestWorkItems,
      attachmentsWikiUrl: attachmentWikiUrl,
      linkedWiOptions,
    });
    try {
      changeDataFactory = new ChangeDataFactory(
        this.teamProjectName,
        repoId,
        from,
        to,
        rangeType,
        linkTypeFilterArray,
        branchName,
        includePullRequests,
        includePullRequestWorkItems,
        attachmentWikiUrl,
        includeChangeDescription,
        includeCommittedBy,
        this.dgDataProviderAzureDevOps,
        this.attachmentsBucketName,
        this.minioEndPoint,
        this.minioAccessKey,
        this.minioSecretKey,
        this.PAT,
        undefined,
        systemOverviewQuery,
        undefined,
        linkedWiOptions,
        requestedByBuild,
        includeUnlinkedCommits,
        this.formattingSettings,
        workItemFilterOptions,
        compareMode,
        replaceTaskWithParent,
        baselineOptions,
        changeFilterOptions,
      );
      try {
        await changeDataFactory.fetchSvdData();
      } finally {
        // Also when it fails part-way: a run that fails after discovery is the one whose versions are needed.
        this.resolvedRange = changeDataFactory.getResolvedRange();
        this.funnel = changeDataFactory.getFunnel();
      }
      adoptedChangesData = changeDataFactory.getAdoptedData();
      const resolvedCtx = changeDataFactory.getResolvedContextName();
      if (resolvedCtx) this.resolvedContextName = resolvedCtx;
      this.minioAttachmentData.push(...changeDataFactory.getAttachmentMinioData());
    } catch (error) {
      logger.error(`Error initializing change table factory: ${error}`);
      throw error;
    }
    try {
      const contentControls: contentControl[] = [];
      const baseStyles = {
        IsItalic: false,
        IsUnderline: false,
        Size: 10,
        Uri: null,
        Font: 'Arial',
        InsertLineBreak: false,
        InsertSpace: false,
      };

      const headerStyles = {
        ...baseStyles,
        isBold: true, // Specific to header
      };

      const styles = {
        ...baseStyles,
        isBold: false, // Specific to regular styles
      };
      for (const element of adoptedChangesData) {
        switch (element.contentControl) {
          case 'required-states-and-modes':
            const contentControl: contentControl = await this.generateChangesSkin(
              element.data,
              contentControlTitle,
              headerStyles,
              styles,
              headingLevel,
            );
            contentControls.push(contentControl);
            break;
          case 'non-associated-commits-content-control':
            const nonAssociatedCommitsSkin = await this.skins.addNewContentToDocumentSkin(
              element.contentControl,
              this.skins.SKIN_TYPE_TABLE,
              element.data,
              headerStyles,
              styles,
              headingLevel,
            );
            contentControls.push({ title: element.contentControl, wordObjects: nonAssociatedCommitsSkin });
            break;
          case 'system-overview-content-control':
            const overviewSkin = await this.skins.addNewContentToDocumentSkin(
              element.contentControl,
              this.skins.SKIN_TYPE_SYSTEM_OVERVIEW,
              element.data,
              headerStyles,
              styles,
              headingLevel,
              true,
            );
            contentControls.push({ title: element.contentControl, wordObjects: overviewSkin });
            break;
          case 'system-installation-content-control':
            const installationSkin = await this.skins.addNewContentToDocumentSkin(
              element.contentControl,
              this.skins.SKIN_TYPE_INSTALLATION,
              element.data,
              headerStyles,
              styles,
              headingLevel,
              true,
            );
            contentControls.push({ title: element.contentControl, wordObjects: installationSkin });
            break;
          case 'release-range-content-control': {
            const wiData = [
              {
                fields: element.data,
                Source: 0,
                level: 0,
              },
            ];
            const inheritedStyles = {
              ...styles,
              Font: null,
              Size: 0,
            };
            const rangeSkins = await this.skins.addNewContentToDocumentSkin(
              element.contentControl,
              this.skins.SKIN_TYPE_COVER_PAGE,
              wiData,
              headerStyles,
              inheritedStyles,
              headingLevel,
            );
            const flatRangeSkins = ([] as any[]).concat(...rangeSkins);
            contentControls.push({ title: element.contentControl, wordObjects: flatRangeSkins });
            break;
          }
          default:
            const skin = await this.skins.addNewContentToDocumentSkin(
              element.contentControl,
              this.skins.SKIN_TYPE_TABLE, //add another types too to support system-overview as well
              element.data,
              headerStyles,
              styles,
              headingLevel,
            );
            contentControls.push({ title: element.contentControl, wordObjects: skin });
        }
      }

      const isSvdChangesControl =
        String(contentControlTitle || '')
          .trim()
          .toLowerCase() === 'required-states-and-modes';
      if (isSvdChangesControl) {
        const releaseZipFileName = await this.resolveSvdReleaseZipFileName(
          rangeType,
          changeDataFactory.getResolvedTo(),
        );
        const releaseFileControlTitle = 'release-file-content-control';
        contentControls.push(
          ...(await this.addReleaseFileContentControl(releaseFileControlTitle, releaseZipFileName)),
        );
      }

      return contentControls;
    } catch (error) {
      logger.error(`Error adding change description table: ${error.message}`);
      throw error;
    }
  }

  private async generateChangesSkin(
    adoptedChangesData: any,
    contentControlTitle: string,
    headerStyles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    styles: {
      isBold: boolean;
      IsItalic: boolean;
      IsUnderline: boolean;
      Size: number;
      Uri: any;
      Font: string;
      InsertLineBreak: boolean;
      InsertSpace: boolean;
    },
    headingLevel: number,
  ) {
    try {
      const contentControl = { title: contentControlTitle, wordObjects: [] };

      for (const artifactChangesData of adoptedChangesData) {
        if (artifactChangesData.artifact) {
          let paragraphSkins = await this.skins.addNewContentToDocumentSkin(
            contentControlTitle,
            this.skins.SKIN_TYPE_PARAGRAPH,
            artifactChangesData.artifact,
            headerStyles,
            styles,
            headingLevel,
          );
          paragraphSkins.forEach((skin) => {
            contentControl.wordObjects.push(skin);
          });
        }

        let tableSkins =
          artifactChangesData.artifactChanges?.length > 0
            ? await this.skins.addNewContentToDocumentSkin(
                contentControlTitle,
                this.skins.SKIN_TYPE_TABLE,
                artifactChangesData.artifactChanges,
                headerStyles,
                styles,
                headingLevel,
              )
            : artifactChangesData.errorMessage
              ? await this.skins.addNewContentToDocumentSkin(
                  contentControlTitle,
                  this.skins.SKIN_TYPE_PARAGRAPH,
                  artifactChangesData.errorMessage,
                  headerStyles,
                  styles,
                  0,
                )
              : null;

        tableSkins.forEach((skin) => {
          contentControl.wordObjects.push(skin);
        });
      }
      return contentControl;
    } catch (error) {
      logger.error(`Error generating changes skins: ${error.message}`);
      throw error;
    }
  }

  async addPullRequestDescriptionTable(
    repoId: string,
    prIds: any[],
    linkTypeFilterArray: string[],
    workItemFilterOptions: any,
    contentControlTitle: string,
    headingLevel?: number,
    contentControl?: contentControl,
  ) {
    let adoptedChangesData;
    logger.debug(`fetching data with params:
      repoId:${repoId}
      prIds:${prIds}
      linkTypeFilterArray:${linkTypeFilterArray}
      teamProjectName:${this.teamProjectName}`);

    try {
      let pullRequestDataFactory = new PullRequestDataFactory(
        this.teamProjectName,
        repoId,
        prIds,
        linkTypeFilterArray,
        this.dgDataProviderAzureDevOps,
        this.templatePath,
        this.attachmentsBucketName,
        this.minioEndPoint,
        this.minioAccessKey,
        this.minioSecretKey,
        this.PAT,
        this.formattingSettings,
        workItemFilterOptions,
      );
      await pullRequestDataFactory.fetchData();
      await pullRequestDataFactory.jsonSkinDataAdpater();
      this.minioAttachmentData.push(...pullRequestDataFactory.attachmentMinioData);
      adoptedChangesData = pullRequestDataFactory.getAdoptedData();
    } catch (error) {
      logger.error(`Error initializing pull request data factory: ${error}`);
      throw error;
    }
    try {
      if (!contentControl) {
        contentControl = { title: contentControlTitle, wordObjects: [] };
      }
      logger.debug('addNewContentToDocumentSkin', {
        contentControlTitle,
        skinType: this.skins.SKIN_TYPE_TABLE,
        defaultStyles,
        headingLevel,
      });

      for (const artifactChangesData of adoptedChangesData) {
        let paragraphSkins = await this.skins.addNewContentToDocumentSkin(
          contentControlTitle,
          this.skins.SKIN_TYPE_PARAGRAPH,
          artifactChangesData.artifact,
          undefined,
          defaultStyles,
          headingLevel,
        );

        let tableSkins = await this.skins.addNewContentToDocumentSkin(
          contentControlTitle,
          this.skins.SKIN_TYPE_TABLE,
          artifactChangesData.artifactChanges,
          undefined,
          defaultStyles,
          headingLevel,
        );
        paragraphSkins.forEach((skin) => {
          contentControl.wordObjects.push(skin);
        });
        tableSkins.forEach((skin) => {
          contentControl.wordObjects.push(skin);
        });
        return contentControl;
      }
    } catch (error) {
      logger.error(`Error adding pull request description table: ${error.message}`);
      throw error;
    }
  }

  async addSRSContent(
    queriesRequest: any,
    contentControlTitle: string,
    headingLevel?: number,
    displayMode?: string,
  ) {
    let adoptedRequirementsData;
    try {
      logger.debug('adding SRS content with params', { queriesRequest });

      let srsDataFactory = new RequirementsDataFactory(
        this.teamProjectName,
        this.templatePath,
        this.attachmentsBucketName,
        this.minioEndPoint,
        this.minioAccessKey,
        this.minioSecretKey,
        this.PAT,
        this.dgDataProviderAzureDevOps,
        queriesRequest,
        this.formattingSettings,
        true,
        displayMode || 'hierarchical',
        false,
        'srs',
      );
      await srsDataFactory.fetchRequirementsData();
      adoptedRequirementsData = srsDataFactory.getAdoptedData();
      this.minioAttachmentData.push(...srsDataFactory.getAttachmentMinioData());
    } catch (error) {
      logger.error(`Error initializing requirements data factory: ${error}`);
      throw error;
    }

    try {
      const contentControls: contentControl[] = [];
      const baseStyles = {
        IsItalic: false,
        IsUnderline: false,
        Size: 10,
        Uri: null,
        Font: 'Arial',
        InsertLineBreak: false,
        InsertSpace: false,
      };

      const headerStyles = {
        ...baseStyles,
        isBold: true, // Specific to header
      };

      const styles = {
        ...baseStyles,
        isBold: false, // Specific to regular styles
      };

      // Handle system requirements
      if (adoptedRequirementsData.systemRequirementsData) {
        const systemReqSkin = await this.skins.addNewContentToDocumentSkin(
          'system-requirements',
          this.skins.SKIN_TYPE_SYSTEM_OVERVIEW,
          adoptedRequirementsData.systemRequirementsData,
          headerStyles,
          styles,
          headingLevel,
          true,
        );
        contentControls.push({ title: 'system-requirements', wordObjects: systemReqSkin });
      }

      // Handle traceability data
      const traceabilityConfig = [
        {
          data: adoptedRequirementsData.sysReqToSoftReqAdoptedData || {},
          title: 'requirements-traceability',
          noDataMessage: 'No System to Software Requirements traceability data',
        },
        {
          data: adoptedRequirementsData.softReqToSysReqAdoptedData || {},
          title: 'reverse-requirements-traceability',
          noDataMessage: 'No Software to System Requirements traceability data',
        },
      ];

      for (const { data, title, noDataMessage } of traceabilityConfig) {
        if (data && (data.adoptedData || data.title)) {
          data['errorMessage'] =
            !data['adoptedData'] || data['adoptedData'].length === 0 ? noDataMessage : null;

          const contentControlResults: contentControl = {
            title,
            wordObjects: [],
          };

          const traceabilitySkins = await this.skins.addNewContentToDocumentSkin(
            title,
            this.skins.SKIN_TYPE_TRACE,
            data,
            headerStyles,
            styles,
            headingLevel,
          );

          traceabilitySkins.forEach((skin) => {
            contentControlResults.wordObjects.push(skin);
          });

          contentControls.push(contentControlResults);
        }
      }

      return contentControls;
    } catch (error) {
      logger.error(`Error adding SRS content: ${error.message}`);
      throw error;
    }
  }

  async addSysRSContent(queriesRequest: any, contentControlTitle: string, headingLevel?: number) {
    let adoptedRequirementsData;
    try {
      logger.debug('adding SysRS content with params', { queriesRequest });

      let sysRsDataFactory = new RequirementsDataFactory(
        this.teamProjectName,
        this.templatePath,
        this.attachmentsBucketName,
        this.minioEndPoint,
        this.minioAccessKey,
        this.minioSecretKey,
        this.PAT,
        this.dgDataProviderAzureDevOps,
        queriesRequest,
        this.formattingSettings,
        true,
        'hierarchical',
        false, // includeTFSLinks – SysRS documents don't include TFS link columns in requirement tables
        'sysrs',
      );
      await sysRsDataFactory.fetchRequirementsData();
      adoptedRequirementsData = sysRsDataFactory.getAdoptedData();
      this.minioAttachmentData.push(...sysRsDataFactory.getAttachmentMinioData());
    } catch (error) {
      logger.error(`Error initializing SysRS requirements data factory: ${error}`);
      throw error;
    }

    try {
      const contentControls: contentControl[] = [];
      const baseStyles = {
        IsItalic: false,
        IsUnderline: false,
        Size: 10,
        Uri: null,
        Font: 'Arial',
        InsertLineBreak: false,
        InsertSpace: false,
      };

      const headerStyles = {
        ...baseStyles,
        isBold: true,
      };

      const styles = {
        ...baseStyles,
        isBold: false,
      };
      const sysRsSectionAnchor = 'requirements-root';

      if (adoptedRequirementsData.systemRequirementsData) {
        const systemReqSkin = await this.skins.addNewContentToDocumentSkin(
          'system-requirements',
          this.skins.SKIN_TYPE_SYSTEM_OVERVIEW,
          adoptedRequirementsData.systemRequirementsData,
          headerStyles,
          styles,
          headingLevel,
          true,
        );
        const sectionAnchorMarker = {
          type: 'paragraph',
          runs: [{ text: `{{section-anchor:${sysRsSectionAnchor}}}` }],
        };
        contentControls.push({
          title: 'system-requirements',
          wordObjects: [sectionAnchorMarker, ...systemReqSkin],
        });
      }

      const criticalRows = Array.isArray(adoptedRequirementsData.criticalRequirementsData)
        ? adoptedRequirementsData.criticalRequirementsData
        : [];
      const criticalDataRaw =
        criticalRows.length > 0
          ? criticalRows
          : [
              {
                fields: [
                  { name: 'ID', value: '' },
                  { name: 'Title', value: 'No priority 1 requirements found' },
                  { name: 'Comment', value: '' },
                ],
              },
            ];
      const criticalRequirementsAdapter = new CriticalRequirementsTableSkinAdapter(criticalDataRaw);
      criticalRequirementsAdapter.adoptSkinData();
      const criticalData = criticalRequirementsAdapter.getAdoptedData();
      const criticalSkin = await this.skins.addNewContentToDocumentSkin(
        'critical-requirements',
        this.skins.SKIN_TYPE_TABLE,
        criticalData,
        headerStyles,
        styles,
        headingLevel,
      );
      contentControls.push({ title: 'critical-requirements', wordObjects: criticalSkin });

      const vcrmRows = Array.isArray(adoptedRequirementsData.vcrmData)
        ? adoptedRequirementsData.vcrmData
        : [];
      const vcrmDataRaw =
        vcrmRows.length > 0
          ? vcrmRows
          : [
              {
                fields: [
                  { name: 'ID', value: '' },
                  { name: 'Section', value: '' },
                  { name: 'Title', value: 'No requirements available' },
                  { name: 'Verification Method', value: '' },
                  { name: 'Site', value: '' },
                  { name: 'Test Phase', value: '' },
                ],
              },
            ];
      const vcrmAdapter = new VcrmTableSkinAdapter(vcrmDataRaw);
      vcrmAdapter.adoptSkinData();
      const vcrmData = vcrmAdapter.getAdoptedData();
      const vcrmSkin = await this.skins.addNewContentToDocumentSkin(
        'vcrm',
        this.skins.SKIN_TYPE_TABLE,
        vcrmData,
        headerStyles,
        styles,
        headingLevel,
      );
      contentControls.push({ title: 'vcrm', wordObjects: vcrmSkin });

      if (queriesRequest?.customerRequirements) {
        const coverage = adoptedRequirementsData.customerCoverageTableData;
        const shouldRenderChapter6 =
          !!coverage?.error || (Array.isArray(coverage?.rows) && coverage.rows.length > 0);

        if (shouldRenderChapter6) {
          const wordObjects: any[] = [];

          wordObjects.push(
            ...(await this.skins.addNewContentToDocumentSkin(
              'traceability-intro',
              this.skins.SKIN_TYPE_PARAGRAPH,
              [
                {
                  fields: [
                    {
                      name: '',
                      value:
                        'The following table maps customer requirements to the system requirements that cover them.',
                    },
                  ],
                },
              ],
              headerStyles,
              styles,
              headingLevel,
            )),
          );

          let traceData;
          if (coverage?.error) {
            traceData = {
              adoptedData: [],
              errorMessage: coverage.error,
              groupedHeader: buildGroupedHeader('Customer', 'System', COLOR_REQ_SYS, COLOR_TEST_SOFT, {
                leftColumns: 2,
                rightColumns: 2,
              }),
            };
          } else {
            const adapter = new CustomerCoverageTableSkinAdapter(coverage.rows, {}, coverage.sourceOrder);
            adapter.adoptSkinData();
            traceData = adapter.getAdoptedData();
          }
          wordObjects.push(
            ...(await this.skins.addNewContentToDocumentSkin(
              'customer-traceability',
              this.skins.SKIN_TYPE_TRACE,
              traceData,
              headerStyles,
              styles,
              headingLevel,
            )),
          );

          contentControls.push({ title: 'customer-traceability', wordObjects });
        }
      }

      const traceabilityConfig = [
        {
          requested: !!queriesRequest?.subsystemToSystemRequirements,
          data: adoptedRequirementsData.subsystemToSystemTraceAdoptedData || {},
          title: 'subsystem-to-system-trace',
          noDataMessage: 'No Sub-System to System traceability data',
        },
        {
          requested: !!queriesRequest?.systemToSubsystemRequirements,
          data: adoptedRequirementsData.systemToSubsystemTraceAdoptedData || {},
          title: 'system-to-subsystem-trace',
          noDataMessage: 'No System to Sub-System traceability data',
        },
      ];

      for (const { requested, data, title, noDataMessage } of traceabilityConfig) {
        if (!requested) continue;
        data['errorMessage'] =
          !data['adoptedData'] || data['adoptedData'].length === 0 ? noDataMessage : null;

        const contentControlResults: contentControl = {
          title,
          wordObjects: [],
        };

        const traceabilitySkins = await this.skins.addNewContentToDocumentSkin(
          title,
          this.skins.SKIN_TYPE_TRACE,
          data,
          headerStyles,
          styles,
          headingLevel,
        );

        traceabilitySkins.forEach((skin) => {
          contentControlResults.wordObjects.push(skin);
        });

        contentControls.push(contentControlResults);
      }

      return contentControls;
    } catch (error) {
      logger.error(`Error adding SysRS content: ${error.message}`);
      throw error;
    }
  }

  getDocument() {
    return this.skins.getDocumentSkin();
  }

  async writeToJson(contentControlData) {
    return new Promise((resolve, reject) => {
      const timeNow = Date.now();
      let jsonObj = JSON.stringify(contentControlData);
      let jsonName = this.teamProjectName + timeNow.toString() + '.json';
      let localJsonPath = `./${this.jsonFileBucketName}/${jsonName}`;
      if (!fs.existsSync(`./${this.jsonFileBucketName}`)) {
        fs.mkdirSync(`./${this.jsonFileBucketName}`);
      }
      fs.writeFile(localJsonPath, jsonObj, function (error) {
        if (error) {
          logger.error('issue writing to json due to : ' + error);
          // An Error, not a string: the route reads error.message and error.code.
          return reject(Object.assign(new Error('issue writing to json due to: ' + error), { code: (error as any)?.code }));
        }
        resolve({
          localJsonPath,
          jsonName,
        });
      });
    });
  }
  // An Error (not a string) so the route's error.message / error.code reach the caller. The S3 error
  // code (e.g. NoSuchBucket) is kept as `code`; only the bucket name is added, never the credentials.
  private minioUploadError(error: any, bucketName: string): Error {
    return Object.assign(new Error('issue uploading to minio due to : ' + error), {
      code: typeof error?.code === 'string' ? error.code : undefined,
      bucketName,
    });
  }
  async uploadToMinio(jsonLocalData, minioEndPoint, jsonFileBucketName) {
    return new Promise((resolve, reject) => {
      try {
        const minioClient = new Minio.Client({
          endPoint: minioEndPoint.split(':')[0],
          port: 9000,
          useSSL: false,
          accessKey: this.minioAccessKey,
          secretKey: this.minioSecretKey,
        });
        // Tags the object with the run id so a later diff can be traced back to its source
        // MinIO artifact — the manifest's artifacts[] pointer is only as useful as the object
        // it points at being identifiable independently of that pointer.
        const runId = runContextStore.getStore()?.runId;
        const metaData: Record<string, string> = {
          'Content-Type': 'application/json', // or any other metadata if required
          ...(runId ? { 'x-docgen-run-id': runId } : {}),
        };
        minioClient
          .fPutObject(
            jsonFileBucketName,
            jsonLocalData.jsonName,
            jsonLocalData.localJsonPath,
            metaData, // this is optional, you can remove it if no metadata is needed
          )
          .then(() => {
            logger.info('File uploaded successfully.');
            resolve({
              jsonPath: `http://${minioEndPoint}/${jsonFileBucketName}/${jsonLocalData.jsonName}`,
              jsonName: jsonLocalData.jsonName,
            });
          })
          .catch((error) => {
            logger.error('issue uploading to minio due to : ' + error);
            reject(this.minioUploadError(error, jsonFileBucketName));
          });
      } catch (error) {
        logger.error('issue uploading to minio due to : ' + error);
        reject(this.minioUploadError(error, jsonFileBucketName));
      }
    });
  }
  deleteFile(jsonLocalData) {
    try {
      fs.unlinkSync(jsonLocalData.localJsonPath);
      logger.info(`File removed at :${jsonLocalData.localJsonPath}`);
    } catch (err) {
      logger.error(err);
    }
  }
} //class
