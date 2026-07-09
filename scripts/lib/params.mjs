import { GetParametersByPathCommand, SSMClient } from '@aws-sdk/client-ssm';

/**
 * Loads operator config from SSM Parameter Store (/secure-notes/*), the
 * single config source the stacks publish — no ids hardcoded in scripts,
 * no scraping CloudFormation outputs. Keys are the last path segment,
 * e.g. 'user-pool-id', 'test-client-id', 'api-url'.
 */
export async function loadConfig(region = 'us-east-1') {
  const ssm = new SSMClient({ region });
  const config = {};
  let NextToken;
  do {
    const res = await ssm.send(
      new GetParametersByPathCommand({ Path: '/secure-notes/', NextToken }),
    );
    for (const p of res.Parameters ?? []) {
      config[p.Name.split('/').pop()] = p.Value;
    }
    NextToken = res.NextToken;
  } while (NextToken);
  if (!config['user-pool-id']) {
    throw new Error('No /secure-notes/* parameters found — are the stacks deployed?');
  }
  return config;
}
