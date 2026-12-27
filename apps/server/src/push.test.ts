import { createECDH, randomBytes } from 'node:crypto';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { buildApp } from './app.js';
import { migrate, seed } from './db/index.js';
import { createTestDb } from './db/testDb.js';
import { bowlNow } from './sim/simulator.js';
import { EventEmitter } from 'node:events';

let sql: Sql;
let drop: () => Promise<void>;
let app: ReturnType<typeof buildApp>;

const keys = () => {
  const browser = createECDH('prime256v1');
  return { p256dh: browser.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
};
const subscribe = (payload: unknown) => app.inject({ method: 'POST', url: '/api/push/subscribe', payload: payload as object });

beforeAll(async () => {
  const { publicKey, privateKey } = webpush.generateVAPIDKeys();
  vi.stubEnv('VAPID_PUBLIC_KEY', publicKey);
  vi.stubEnv('VAPID_PRIVATE_KEY', privateKey);
  ({ sql, drop } = await createTestDb());
  await migrate(sql);
  await seed(sql);
  app = buildApp(sql, { jwtSecret: 'test' });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await app.close();
  await drop();
});

it('takes real push services only, and keeps one row per browser', async () => {
  for (const endpoint of ['https://localhost/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/fcm.googleapis.com/', 'https://a@fcm.googleapis.com/x']) {
    expect((await subscribe({ endpoint, keys: keys() })).statusCode, endpoint).toBe(400);
  }
  expect((await subscribe({ endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys: { p256dh: 'x', auth: 'y' } })).statusCode).toBe(400);
  for (const endpoint of ['https://fcm.googleapis.com/fcm/send/a', 'https://fcm.googleapis.com/fcm/send/a', 'https://updates.push.services.mozilla.com/wpush/v2/b']) {
    expect((await subscribe({ endpoint, keys: keys() })).statusCode).toBe(201);
  }
  expect(await sql`SELECT 1 FROM push_subscriptions`).toHaveLength(2);
});

it('sends one alert per wicket, and forgets browsers that have switched it off', async () => {
  const send = vi.spyOn(webpush, 'sendNotification').mockImplementation(async ({ endpoint }) => {
    if (endpoint.includes('mozilla')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    return { statusCode: 201, body: '', headers: {} };
  });
  const bus = new EventEmitter();
  let wickets = 0;
  bus.on('demo', (message) => message.type === 'ball' && message.wicket && wickets++);
  while (!wickets) await bowlNow(sql, bus, app.log);
  await vi.waitFor(async () => expect(await sql`SELECT endpoint FROM push_subscriptions`).toEqual([{ endpoint: 'https://fcm.googleapis.com/fcm/send/a' }]));
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(send.mock.calls[0][1]))).toMatchObject({ title: 'WICKET! Abhishek Sharma b MA Starc', body: 'Sunrisers Hyderabad are 2/1 after 0.5 overs' });
});
