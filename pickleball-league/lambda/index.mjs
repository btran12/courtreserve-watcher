// AWS Lambda entry point (Function URL, payload v2).
import { createApp } from './app.mjs';
import { DynamoStore } from './dynamo-store.mjs';

const store = new DynamoStore({ tableName: process.env.TABLE_NAME });
const app = createApp({ store, adminPin: process.env.ADMIN_PIN });

export const handler = async (event = {}) => {
  const method = event.requestContext?.http?.method || event.httpMethod || 'GET';
  let body = event.body;
  if (typeof body === 'string' && event.isBase64Encoded) {
    body = Buffer.from(body, 'base64').toString('utf8');
  }
  return app.handle({
    method,
    rawPath: event.rawPath || event.path || '/',
    query: event.queryStringParameters || {},
    headers: event.headers || {},
    body,
  });
};
