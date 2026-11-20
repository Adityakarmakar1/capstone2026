import { describe, it, expect, afterAll } from 'vitest';
import { loadConfig, resetConfig } from '../config.ts';

describe('Config loader — fail-fast', () => {

  afterAll(() => resetConfig());

  it('loads valid config', () => {
    resetConfig();
    const cfg = loadConfig({
      MONGODB_URI: 'mongodb://localhost:27017/test',
      REDIS_URL: 'redis://localhost:6379',
      NODE_ENV: 'test',
    });
    expect(cfg.mongodbUri).toBe('mongodb://localhost:27017/test');
    expect(cfg.nodeEnv).toBe('test');
  });

  it('applies defaults for optional values', () => {
    resetConfig();
    const cfg = loadConfig({ MONGODB_URI: 'mongodb://localhost:27017/test' });
    expect(cfg.scanMaxPagesDefault).toBe(25);
    expect(cfg.scanConcurrencyHard).toBe(4);
    expect(cfg.logLevel).toBe('info');
  });

  it('coerces string numbers to integers', () => {
    resetConfig();
    const cfg = loadConfig({
      MONGODB_URI: 'mongodb://localhost:27017/test',
      PORT: '4001',
      SCAN_MAX_PAGES_DEFAULT: '50',
    });
    expect(cfg.port).toBe(4001);
    expect(cfg.scanMaxPagesDefault).toBe(50);
  });

  it('caches config after first load', () => {
    resetConfig();
    const cfg1 = loadConfig({ MONGODB_URI: 'mongodb://localhost/test' });
    const cfg2 = loadConfig({ MONGODB_URI: 'mongodb://other/test' }); // ignored
    expect(cfg1).toBe(cfg2);
  });
});
