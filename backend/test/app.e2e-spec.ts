import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { APP_OPTIONS, configureApp } from '../src/app-setup';

/**
 * L197 — e2e de l'API réelle : santé publique et garde PIN.
 *
 * L'application est montée comme dans main.ts (NestFactory + configureApp :
 * préfixe /api, gardes globales), jamais par Test.createTestingModule (cf.
 * src/body-parsing.e2e.spec.ts). Données dans un dossier jetable, aucun
 * secret ni réseau : la clé Anthropic est factice (aucun appel n'est fait).
 */
const PIN = '4321';
const ENV_KEYS = [
  'APP_PIN',
  'DATA_DIR',
  'UPLOAD_DIR',
  'DEMO_FORCED',
  'DEMO_FORCED_HOSTS',
  'NODE_ENV',
  'ANTHROPIC_API_KEY',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
let dataDir: string;
let app: NestExpressApplication;
let server: App;

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-e2e-'));
  process.env.APP_PIN = PIN;
  process.env.DATA_DIR = dataDir;
  process.env.UPLOAD_DIR = path.join(dataDir, 'uploads');
  process.env.NODE_ENV = 'test';
  // Clé factice : sans elle, le SDK cherche des identifiants en tâche de fond
  // et requiert des fichiers après la fin de Jest.
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-e2e';
  delete process.env.DEMO_FORCED;
  delete process.env.DEMO_FORCED_HOSTS;

  app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...APP_OPTIONS,
    logger: false,
  });
  configureApp(app);
  await app.init();
  server = app.getHttpServer();
});

afterAll(async () => {
  await app?.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('GET /api/health', () => {
  it('répond 200 sans PIN, avec status ok et un horodatage ISO', async () => {
    const res = await request(server).get('/api/health');
    expect(res.status).toBe(200);
    const body = res.body as { status: unknown; timestamp: unknown };
    expect(body.status).toBe('ok');
    expect(typeof body.timestamp).toBe('string');
    expect(new Date(body.timestamp as string).toISOString()).toBe(
      body.timestamp,
    );
  });
});

describe('garde PIN sur une route protégée (GET /api/budgets)', () => {
  it('sans jeton → 401', async () => {
    const res = await request(server).get('/api/budgets');
    expect(res.status).toBe(401);
  });

  it('mauvais PIN → 401', async () => {
    const res = await request(server)
      .get('/api/budgets')
      .set('Authorization', 'Bearer 0000');
    expect(res.status).toBe(401);
  });

  it('jeton sans le schéma Bearer → 401', async () => {
    const res = await request(server)
      .get('/api/budgets')
      .set('Authorization', PIN);
    expect(res.status).toBe(401);
  });

  it('bon PIN → 200', async () => {
    const res = await request(server)
      .get('/api/budgets')
      .set('Authorization', `Bearer ${PIN}`);
    expect(res.status).toBe(200);
  });
});

describe('route inconnue sous /api', () => {
  it('avec le PIN → 404', async () => {
    const res = await request(server)
      .get('/api/route-qui-n-existe-pas')
      .set('Authorization', `Bearer ${PIN}`);
    expect(res.status).toBe(404);
  });
});

describe('POST /api/statements/:id/account-holder (L202)', () => {
  it('sans jeton → 401', async () => {
    const res = await request(server)
      .post('/api/statements/2026-03/account-holder')
      .send({ decision: 'keep' });
    expect(res.status).toBe(401);
  });

  it('avec le PIN, relevé absent → 404', async () => {
    const res = await request(server)
      .post('/api/statements/2026-03/account-holder')
      .set('Authorization', `Bearer ${PIN}`)
      .send({ decision: 'keep' });
    expect(res.status).toBe(404);
  });
});
