/**
 * SonarQube Cloud API client (EU V2 region)
 * Base URL: https://api.sonarcloud.io
 * Auth: Bearer <SONAR_TOKEN>
 * Uses global fetch (Node 18+)
 */

const BASE_URL = 'https://api.sonarcloud.io';
const API_VERSION = 'v2';

export interface SonarIssue {
  key: string;
  rule: string;
  severity: 'BLOCKER' | 'CRITICAL' | 'MAJOR' | 'MINOR' | 'INFO';
  type: 'CODE_SMELL' | 'BUG' | 'VULNERABILITY' | 'SECURITY_HOTSPOT';
  component: string;
  line?: number;
  effort?: string;
  status: 'OPEN' | 'CONFIRMED' | 'REOPENED' | 'RESOLVED' | 'CLOSED';
  message: string;
}

export interface SonarQualityGate {
  status: 'OK' | 'WARN' | 'ERROR' | 'PENDING';
  conditions: Array<{
    metric: string;
    operator: string;
    value: string;
    status: 'OK' | 'WARN' | 'ERROR';
  }>;
}

export interface SonarProjectStatus {
  status: 'OK' | 'WARN' | 'ERROR';
  component?: string;
  componentText?: string;
}

/**
 * Search SonarQube Cloud issues
 * GET /api/issues/search
 * Filters: types, severities, statuses
 */
export async function searchSonarIssues(
  token: string,
  org: string,
  projectKey: string,
  types: string[] = ['CODE_SMELL', 'BUG'],
  severities: string[] = ['MINOR', 'MAJOR']
): Promise<SonarIssue[]> {
  const url = new URL(`${BASE_URL}/api/${API_VERSION}/issues/search`);
  url.searchParams.set('org', org);
  url.searchParams.set('projectKey', projectKey);
  url.searchParams.set('types', types.join(','));
  url.searchParams.set('severities', severities.join(','));
  url.searchParams.set('statuses', 'OPEN');

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });

  if (response.status === 429) {
    // Rate limit - retry with backoff handled by caller
    const error = new Error('Rate limit exceeded');
    error.name = 'RateLimitError';
    throw error;
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`SonarQube API error ${response.status}: ${errorText}`);
  }

  const data = await response.json() as { issues?: SonarIssue[] };
  return data.issues || [];
}

/**
 * Get quality gate status for a pull request
 * GET /api/v2/pullRequests/{prKey}/quality-gate
 */
export async function getPullRequestQualityGate(
  token: string,
  prKey: string
): Promise<SonarQualityGate> {
  const url = new URL(`${BASE_URL}/api/${API_VERSION}/pullRequests/${prKey}/quality-gate`);

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });

  if (response.status === 429) {
    const error = new Error('Rate limit exceeded');
    error.name = 'RateLimitError';
    throw error;
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`SonarQube quality gate API error ${response.status}: ${errorText}`);
  }

  return response.json() as Promise<SonarQualityGate>;
}

/**
 * Get project quality gate status
 * GET /api/v2/projects/{projectKey}/quality-gate
 */
export async function getProjectQualityGate(
  token: string,
  projectKey: string
): Promise<SonarProjectStatus> {
  const url = new URL(`${BASE_URL}/api/${API_VERSION}/projects/${projectKey}/quality-gate`);

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`SonarQube project quality gate error ${response.status}: ${errorText}`);
  }

  return response.json() as Promise<SonarProjectStatus>;
}

/**
 * List project branches
 * GET /api/branches
 */
export async function listProjectBranches(
  token: string,
  org: string,
  projectKey: string
): Promise<Array<{ name: string; qualityGate?: SonarQualityGate }>> {
  const url = new URL(`${BASE_URL}/api/${API_VERSION}/branches`);
  url.searchParams.set('org', org);
  url.searchParams.set('projectKey', projectKey);

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`SonarQube branches API error ${response.status}: ${errorText}`);
  }

  return response.json() as Promise<Array<{ name: string; qualityGate?: SonarQualityGate }>>;
}

/**
 * List pull requests
 * GET /api/pull_requests
 */
export async function listPullRequests(
  token: string,
  org: string,
  projectKey: string,
  status: 'open' | 'closed' = 'open'
): Promise<Array<{ key: number; status: string; branch: string }>> {
  const url = new URL(`${BASE_URL}/api/${API_VERSION}/pull_requests`);
  url.searchParams.set('org', org);
  url.searchParams.set('projectKey', projectKey);
  url.searchParams.set('status', status);

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`SonarQube pull requests API error ${response.status}: ${errorText}`);
  }

  return response.json() as Promise<Array<{ key: number; status: string; branch: string }>>;
}