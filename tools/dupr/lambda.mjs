// AWS Lambda adapter (Function URL / API Gateway v2 event) around the shared core in app.mjs.
//
// CloudFormation deploys the build produced by build-template.mjs, which concatenates app.mjs +
// this file into one CommonJS source. The lookup page is hosted separately; this adapter only
// serves the API routes.
import { createEngine, createRouter } from './app.mjs';

// The Node runtimes ship the AWS SDK, so this stays a require (the bundler strips ESM imports).
const { SSMClient, GetParameterCommand, PutParameterCommand } = require('@aws-sdk/client-ssm');

const COOKIE_PARAM = (process.env.DUPR_COOKIE_PARAM || '').trim();
const ssm = new SSMClient({});

// The cookie (__Host-dupr_at + __Host-dupr_rt) lives in an SSM SecureString so a refreshed
// session survives cold starts. When the parameter is missing we fall back to DUPR_COOKIE.
async function readCookie() {
  if (!COOKIE_PARAM) return '';
  try {
    const out = await ssm.send(new GetParameterCommand({ Name: COOKIE_PARAM, WithDecryption: true }));
    return out.Parameter?.Value || '';
  } catch (e) {
    console.error(`cookie parameter ${COOKIE_PARAM} read failed: ${e.message}`);
    return '';
  }
}

async function loadCookie() {
  const value = await readCookie();
  if (value) process.env.DUPR_COOKIE = value;
}

async function persistCookie(value) {
  if (!COOKIE_PARAM) return;
  await ssm.send(new PutParameterCommand({
    Name: COOKIE_PARAM,
    Value: value,
    Type: 'SecureString',
    Overwrite: true,
  }));
}

// One engine (and cache) per warm container.
let engine = null;
let routerPromise = null;

function getRouter() {
  if (!routerPromise) {
    routerPromise = (async () => {
      await loadCookie();
      engine = createEngine(process.env, { persistCookie, reloadCookie: readCookie });
      return createRouter(engine, {
        token: process.env.DUPR_API_TOKEN || '',
        origin: process.env.ALLOWED_ORIGIN || '*',
      });
    })();
    // A failed cold start must not poison the container: forget it so the next invocation retries.
    routerPromise.catch(() => { routerPromise = null; });
  }
  return routerPromise;
}

export const handler = async (event = {}) => {
  const router = await getRouter();

  // EventBridge keep-alive: {"action":"refresh"} rotates the cookie without a user request.
  if (event.action === 'refresh') {
    const cookie = await engine.refresh();
    console.log(`cookie refresh ${cookie ? 'rotated the stored session' : 'did not rotate (no refresh token, or DUPR refused)'}`);
    return {
      statusCode: cookie ? 200 : 502,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshed: !!cookie }),
    };
  }

  const method = event.requestContext?.http?.method || event.httpMethod || 'GET';
  const rawPath = event.rawPath || event.path || '/';
  const pathname = rawPath.replace(/\/+$/, '') || '/';
  const query = event.queryStringParameters || {};
  const headers = event.headers || {};
  let body = event.body || '';
  if (event.isBase64Encoded && body) body = Buffer.from(body, 'base64').toString('utf8');

  return router(method, pathname, query, body, headers);
};
