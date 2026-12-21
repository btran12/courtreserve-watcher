// Runtime configuration. The deploy script rewrites this file for the S3/CloudFront copy.
// Leave apiBase as "/api" for the local dev server (same origin). Static hosts such as
// GitHub Pages have no same-origin API, so they fall back to remoteApiBase (the deployed
// AWS Lambda Function URL from `aws cloudformation describe-stacks --query "Stacks[0].Outputs"`).
window.LEAGUE_CONFIG = {
  apiBase: '/api',
  remoteApiBase: 'https://owurguou3wifj44fam2vx4fade0tchef.lambda-url.us-east-1.on.aws',
};
