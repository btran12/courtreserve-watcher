#!/usr/bin/env node
// Deploy DinkLeague to AWS: DynamoDB + Lambda (Function URL) + private S3 + CloudFront.
// Usage: npm run deploy            (from pickleball-league/)
//        node scripts/deploy.mjs [--stack pickleball-league] [--region us-east-1]
// Env:   LEAGUE_ADMIN_PIN          (override the saved organizer PIN; otherwise generated once)
//        AWS_PROFILE / AWS_REGION etc. are honoured by the AWS CLI.
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = join(APP_ROOT, 'web');
const TEMPLATE = join(APP_ROOT, 'infra', 'template.yaml');
const DEPLOY_DIR = join(APP_ROOT, '.deploy');
const PIN_FILE = join(DEPLOY_DIR, 'admin-pin');
const PACKAGED_TEMPLATE = join(DEPLOY_DIR, 'packaged.yaml');
const STAGE_WEB = join(DEPLOY_DIR, 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

// ── CLI ───────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { stack: 'pickleball-league', region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { args.help = true; continue; }
    if (a === '--stack' || a === '--region') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) fail(`${a} needs a value.`);
      args[a.slice(2)] = value;
      i += 1;
      continue;
    }
    fail(`Unknown option: ${a}`);
  }
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(args.stack)) {
    fail(`Stack name "${args.stack}" must be lowercase letters, digits and hyphens (it is used in S3 bucket names).`);
  }
  return args;
}

function help() {
  console.log(`
DinkLeague deploy

  node scripts/deploy.mjs [options]

Options
  --stack <name>     CloudFormation stack name (default: pickleball-league, lowercase)
  --region <region>  AWS region (default: AWS_REGION / AWS_DEFAULT_REGION / us-east-1)
  --help             Show this help

Environment
  LEAGUE_ADMIN_PIN   Organizer PIN to deploy with. When omitted, the PIN is read from
                     .deploy/admin-pin, or a random 6-digit PIN is generated and saved there.
`);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

function awsEnv() {
  return { ...process.env, AWS_PAGER: '', AWS_DEFAULT_OUTPUT: 'json' };
}

function run(args, { capture = false, allowFail = false } = {}) {
  const res = spawnSync('aws', args, {
    cwd: APP_ROOT,
    env: awsEnv(),
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) fail(`Could not run the AWS CLI (${res.error.message}). Install AWS CLI v2 and make sure "aws" is on PATH.`);
  if (res.status !== 0) {
    const detail = capture ? `${res.stderr || ''}${res.stdout || ''}`.trim() : '';
    if (allowFail) return { ok: false, status: res.status, stderr: detail };
    if (detail) console.error(detail);
    fail(`AWS CLI command failed: aws ${args.slice(0, 3).join(' ')} …`);
  }
  return { ok: true, stdout: capture ? res.stdout.trim() : '' };
}

function awsJson(args) {
  const out = run([...args, '--output', 'json'], { capture: true }).stdout;
  try { return JSON.parse(out || 'null'); } catch { fail(`Could not parse AWS CLI JSON output for: aws ${args.join(' ')}`); }
}

const step = (n, total, text) => console.log(`\n[${n}/${total}] ${text}`);

// ── Organizer PIN ─────────────────────────────────────────────────────────────

function resolvePin() {
  mkdirSync(DEPLOY_DIR, { recursive: true });
  const fromEnv = String(process.env.LEAGUE_ADMIN_PIN || '').trim();
  const saved = existsSync(PIN_FILE) ? readFileSync(PIN_FILE, 'utf8').trim() : '';
  let pin = fromEnv || saved;
  let note = fromEnv ? 'from LEAGUE_ADMIN_PIN' : 'saved in .deploy/admin-pin';
  if (!pin) {
    pin = String(randomInt(100000, 1000000));
    note = 'newly generated';
  }
  if (pin.length < 4 || pin.length > 64) fail('The organizer PIN must be between 4 and 64 characters.');
  if (pin !== saved) {
    writeFileSync(PIN_FILE, `${pin}\n`, { encoding: 'utf8', mode: 0o600 });
    if (fromEnv && saved) console.log('  · Replaced the saved organizer PIN with LEAGUE_ADMIN_PIN.');
  }
  return { pin, note };
}

// ── Web staging ───────────────────────────────────────────────────────────────

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

function stageWeb(apiBase) {
  rmSync(STAGE_WEB, { recursive: true, force: true });
  cpSync(WEB_DIR, STAGE_WEB, { recursive: true });
  writeFileSync(
    join(STAGE_WEB, 'config.js'),
    `// Generated by scripts/deploy.mjs for the AWS deployment (S3 + CloudFront).\nwindow.LEAGUE_CONFIG = { apiBase: ${JSON.stringify(apiBase)} };\n`,
    'utf8',
  );
  return walk(STAGE_WEB).map((file) => {
    const rel = relative(STAGE_WEB, file).split(sep).join('/');
    const isEntry = rel === 'index.html' || rel === 'config.js';
    const isFont = rel.startsWith('fonts/');
    const cacheControl = isEntry ? 'no-cache' : isFont ? 'public, max-age=86400' : 'public, max-age=3600';
    return {
      file,
      key: rel,
      contentType: MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      cacheControl,
    };
  });
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { help(); return; }
  const { stack, region } = args;
  const TOTAL = 8;

  console.log(`\nDinkLeague → AWS  (stack: ${stack}, region: ${region})`);

  step(1, TOTAL, 'Checking AWS credentials');
  const identity = awsJson(['sts', 'get-caller-identity']);
  if (!identity?.Account) fail('Could not read the AWS caller identity.');
  console.log(`  · Account ${identity.Account} as ${identity.Arn}`);

  step(2, TOTAL, 'Resolving organizer PIN');
  const { pin, note } = resolvePin();
  console.log(`  · PIN ${note} (it will be shown again at the end)`);

  step(3, TOTAL, 'Preparing artifact bucket');
  const artifactBucket = `pickleball-league-artifacts-${identity.Account}-${region}`;
  const head = run(['s3api', 'head-bucket', '--bucket', artifactBucket, '--region', region], { capture: true, allowFail: true });
  if (!head.ok) {
    const createArgs = ['s3api', 'create-bucket', '--bucket', artifactBucket, '--region', region];
    if (region !== 'us-east-1') createArgs.push('--create-bucket-configuration', `LocationConstraint=${region}`);
    run(createArgs, { capture: true });
    console.log(`  · Created s3://${artifactBucket}`);
  } else {
    console.log(`  · Using s3://${artifactBucket}`);
  }

  step(4, TOTAL, 'Packaging Lambda code');
  run([
    'cloudformation', 'package',
    '--template-file', TEMPLATE,
    '--s3-bucket', artifactBucket,
    '--s3-prefix', 'api',
    '--output-template-file', PACKAGED_TEMPLATE,
    '--region', region,
  ]);
  console.log(`  · Wrote ${relative(APP_ROOT, PACKAGED_TEMPLATE)}`);

  step(5, TOTAL, 'Deploying CloudFormation stack (DynamoDB, Lambda, Function URL, S3, CloudFront) — this can take a few minutes');
  const deploy = run([
    'cloudformation', 'deploy',
    '--template-file', PACKAGED_TEMPLATE,
    '--stack-name', stack,
    '--capabilities', 'CAPABILITY_IAM',
    '--no-fail-on-empty-changeset',
    '--parameter-overrides', `AdminPin=${pin}`,
    '--region', region,
  ], { capture: true, allowFail: true });
  if (!deploy.ok) {
    if (deploy.stderr) console.error(deploy.stderr.trim());
    const events = awsJson([
      'cloudformation', 'describe-stack-events', '--stack-name', stack, '--region', region,
      '--query', "StackEvents[?contains(ResourceStatus, 'FAILED') || ResourceStatus=='ROLLBACK_IN_PROGRESS'].[LogicalResourceId,ResourceStatus,ResourceStatusReason]",
    ]);
    if (Array.isArray(events) && events.length) {
      console.error('\nMost recent failed stack events:');
      for (const [id, status, reason] of events.slice(0, 8)) console.error(`  - ${id}: ${status}${reason ? ` — ${reason}` : ''}`);
    }
    fail(`Stack deployment failed. Fix the issue above and re-run "npm run deploy".`);
  }

  const outputs = awsJson(['cloudformation', 'describe-stacks', '--stack-name', stack, '--region', region, '--query', 'Stacks[0].Outputs']);
  const out = Object.fromEntries((outputs || []).map((o) => [o.OutputKey, o.OutputValue]));
  for (const key of ['SiteUrl', 'ApiBase', 'SiteBucketName', 'DistributionId']) {
    if (!out[key]) fail(`Stack output ${key} is missing.`);
  }
  const apiBase = String(out.ApiBase).replace(/\/+$/, '');
  const siteBucket = out.SiteBucketName;
  const distributionId = out.DistributionId;
  console.log(`  · Stack is live: ${out.SiteUrl}`);

  step(6, TOTAL, 'Uploading web app to S3');
  const files = stageWeb(apiBase);
  for (const f of files) {
    run([
      's3', 'cp', f.file, `s3://${siteBucket}/${f.key}`,
      '--content-type', f.contentType,
      '--cache-control', f.cacheControl,
      '--only-show-errors',
      '--region', region,
    ], { capture: true });
    console.log(`  · ${f.key}  (${f.contentType})`);
  }
  const remote = awsJson(['s3api', 'list-objects-v2', '--bucket', siteBucket, '--region', region, '--query', 'Contents[].Key']) || [];
  const keep = new Set(files.map((f) => f.key));
  let removed = 0;
  for (const key of remote) {
    if (!keep.has(key)) {
      run(['s3', 'rm', `s3://${siteBucket}/${key}`, '--only-show-errors', '--region', region], { capture: true });
      removed += 1;
    }
  }
  console.log(`  · Uploaded ${files.length} files${removed ? `, removed ${removed} stale` : ''}`);

  step(7, TOTAL, 'Invalidating CloudFront cache');
  const invalidation = awsJson(['cloudfront', 'create-invalidation', '--distribution-id', distributionId, '--paths', '/*', '--region', region]);
  console.log(`  · Invalidation ${invalidation?.Invalidation?.Id || 'submitted'} (${invalidation?.Invalidation?.Status || 'InProgress'})`);

  step(8, TOTAL, 'Smoke-checking the deployed API');
  let healthy = false;
  for (let attempt = 1; attempt <= 6 && !healthy; attempt += 1) {
    try {
      const res = await fetch(`${apiBase}/health`, { headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      healthy = res.ok && body?.ok === true;
      if (healthy) console.log(`  · GET ${apiBase}/health → ${res.status} (${body.storage})`);
      else console.log(`  · Attempt ${attempt}: health returned ${res.status}; retrying…`);
    } catch (err) {
      console.log(`  · Attempt ${attempt}: ${err.message}; retrying…`);
    }
    if (!healthy) await new Promise((r) => setTimeout(r, 4000));
  }
  if (!healthy) console.log('  ! API health check did not answer yet — the Function URL can take a minute to appear.');

  console.log(`
──────────────────────────────────────────────────────────────────────────────
  DinkLeague is deployed

  Site URL       ${out.SiteUrl}
  API base       ${apiBase}
  Organizer PIN  ${pin}
                 (saved in pickleball-league/.deploy/admin-pin, git-ignored)

  Open the site, choose "Organizer sign in" and enter the PIN to set up the league.
  Re-deploy anytime with:  npm run deploy
──────────────────────────────────────────────────────────────────────────────
`);
}

// main() is async only because of the health-check await below
await main();
