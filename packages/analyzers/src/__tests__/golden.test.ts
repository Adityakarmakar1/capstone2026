import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  startStaticBasic,
  startA11yImages,
  startSecHeaders,
  startSecCookie,
  startMixedContent,
  startBrokenLink,
  startPerfImage,
  startUxForms,
  expectations,
  type FixtureServer,
} from 'siteiq-fixtures';
import { connectDB, disconnectDB, Project, Scan, Page, PageObservation, Finding, User } from '@siteiq/db';
import { crawlSite, setTestAllowlist, clearTestAllowlist } from '@siteiq/crawler';
import { ScanStatus } from '@siteiq/shared';
import { analyzeScan } from '../index.js';

const TEST_MONGO_URI = process.env.TEST_MONGODB_URI || 'mongodb://localhost:27017/siteiq_golden_test';
// Only fall back to a system Chrome on Windows; elsewhere Playwright's
// bundled Chromium (installed via `playwright install chromium`) is used.
const CHROME_PATH =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : undefined);
// CI sets SITEIQ_REQUIRE_GOLDEN=1: missing MongoDB must fail the suite
// loudly instead of silently passing every golden test.
const REQUIRE_GOLDEN = process.env.SITEIQ_REQUIRE_GOLDEN === '1';

type FixtureStarter = () => Promise<FixtureServer>;

const FIXTURES: Record<string, FixtureStarter> = {
  'static-basic': startStaticBasic,
  'a11y-images': startA11yImages,
  'sec-headers': startSecHeaders,
  'sec-cookie': startSecCookie,
  'mixed-content': startMixedContent,
  'broken-link': startBrokenLink,
  'perf-image': startPerfImage,
  'ux-forms': startUxForms,
};

describe('Golden Fixture Tests — crawl + zero-recrawl analysis', () => {
  let dbReady = false;
  let userId: mongoose.Types.ObjectId;
  const createdScanIds: mongoose.Types.ObjectId[] = [];
  const createdProjectIds: mongoose.Types.ObjectId[] = [];

  beforeAll(async () => {
    if (CHROME_PATH && !process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = CHROME_PATH;
    }

    try {
      await connectDB(TEST_MONGO_URI);
      dbReady = true;
      const user = await User.findOneAndUpdate(
        { email: 'golden-test@siteiq.local' },
        { email: 'golden-test@siteiq.local' },
        { upsert: true, new: true }
      );
      userId = user._id as mongoose.Types.ObjectId;
    } catch (err) {
      dbReady = false;
      if (REQUIRE_GOLDEN) {
        throw new Error(
          `SITEIQ_REQUIRE_GOLDEN=1 but MongoDB is unreachable at ${TEST_MONGO_URI}: ${err instanceof Error ? err.message : err}`
        );
      }
    }
  });

  afterAll(async () => {
    clearTestAllowlist();
    if (dbReady) {
      if (createdScanIds.length > 0) {
        const pages = await Page.find({ scanId: { $in: createdScanIds } }).select('_id').lean();
        const pageIds = pages.map((p) => p._id);
        await Promise.all([
          Finding.deleteMany({ scanId: { $in: createdScanIds } }),
          PageObservation.deleteMany({ $or: [{ scanId: { $in: createdScanIds } }, { pageId: { $in: pageIds } }] }),
          Page.deleteMany({ scanId: { $in: createdScanIds } }),
          Scan.deleteMany({ _id: { $in: createdScanIds } }),
        ]);
      }
      if (createdProjectIds.length > 0) {
        await Project.deleteMany({ _id: { $in: createdProjectIds } });
      }
      await disconnectDB();
    }
  });

  for (const [fixtureName, starter] of Object.entries(FIXTURES)) {
    it(`matches golden expectations for fixture: ${fixtureName}`, async () => {
      if (!dbReady) return;

      const server = await starter();
      const host = new URL(server.url).host;
      setTestAllowlist([host]);

      try {
        const project = await Project.create({
          userId,
          name: `Golden ${fixtureName}`,
          rootUrl: server.url,
        });
        createdProjectIds.push(project._id as mongoose.Types.ObjectId);

        const scan = await Scan.create({
          projectId: project._id,
          targetUrl: server.url,
          status: ScanStatus.RUNNING,
          scannerVersion: '0.1.0',
          config: {
            maxPages: 5,
            navigationTimeoutMs: 10000,
            totalTimeoutMs: 30000,
            concurrency: 1,
            queryStringPolicy: 'sorted_capped',
            maxQueryVariantsPerPath: 3,
            respectRobotsTxt: false,
            assessmentMode: 'external',
          },
        });
        createdScanIds.push(scan._id as mongoose.Types.ObjectId);

        const controller = new AbortController();
        const crawlResult = await crawlSite(scan, controller);
        expect(crawlResult.status).toBe('completed');

        // Run analyzer purely on stored MongoDB observations (zero re-crawl)
        const analysis = await analyzeScan(scan._id.toString());

        const expectedForFixture = expectations.filter((e) => e.fixture === fixtureName);
        for (const exp of expectedForFixture) {
          // perf-image loads external picsum.photos; skip external-image dimension assertion if offline
          if (fixtureName === 'perf-image') {
            const imgObs = await PageObservation.findOne({ type: 'images', pageId: { $in: (await Page.find({ scanId: scan._id }).select('_id')).map((p) => p._id) } }).lean();
            const imgs = (imgObs?.payload?.images as Array<{ naturalWidth: number }>) ?? [];
            if (imgs.every((i) => i.naturalWidth === 0)) {
              continue;
            }
          }

          const match = analysis.findings.find((f) => f.ruleId === exp.ruleId);
          expect(match, `Expected finding ${exp.ruleId} for ${fixtureName}`).toBeDefined();
          expect(match!.severity).toBe(exp.severity);
          expect(JSON.stringify(match!.evidence)).toContain(exp.evidencePattern);
        }
      } finally {
        clearTestAllowlist();
        await server.close();
      }
    });
  }
});
