/**
 * GitHub REST API client for night-crew-sandbox target repo
 * Base URL: https://api.github.com
 * Auth: Bearer <GITHUB_TOKEN>
 * Uses global fetch (Node 18+)
 */

const BASE_URL = 'https://api.github.com';

export interface GitHubBranch {
  sha: string;
  url: string;
}

export interface GitHubPullRequest {
  number: number;
  head: { ref: string; sha: string };
  base: { ref: string };
  html_url: string;
  state: 'open' | 'closed' | 'merged';
  merged: boolean;
  mergeable: boolean | null;
  title: string;
  body: string;
}

export interface GitHubCommitStatus {
  state: 'success' | 'failure' | 'pending' | 'error';
  description: string;
  target_url: string;
  context: string;
}

/**
 * Get repository information
 * GET /repos/{owner}/{repo}
 */
export async function getRepo(
  token: string,
  owner: string,
  repo: string
): Promise<{
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  html_url: string;
  ssh_url: string;
  clone_url: string;
  default_branch: string;
  default_branch_sha: string;
}> {
  const url = new URL(`${BASE_URL}/repos/${owner}/${repo}`);

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`GitHub API error ${response.status}: ${errorText}`);
  }

  const data = await response.json() as Awaited<ReturnType<typeof getRepo>> & { default_branch_sha?: string };
  return { ...data, default_branch_sha: data.default_branch_sha ?? '' };
}

/**
 * Create a branch in the target repo
 * PUT /repos/{owner}/{repo}/git/refs
 * Creates refs/heads/fix/<issue-key> pointing to main's HEAD
 */
export async function createBranch(
  token: string,
  owner: string,
  repo: string,
  branchName: string
): Promise<GitHubBranch> {
  const baseBranchUrl = new URL(`${BASE_URL}/repos/${owner}/${repo}/git/refs/heads/main`);
  const baseBranchResponse = await fetch(baseBranchUrl.toString(), {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github+json' },
  });
  if (!baseBranchResponse.ok) {
    const errorText = await baseBranchResponse.text();
    throw new Error(`Failed to get base branch: ${errorText}`);
  }
  const baseBranch = await baseBranchResponse.json() as { object: { sha: string } };
  const sha = baseBranch.object.sha;
  const branchUrl = new URL(`${BASE_URL}/repos/${owner}/${repo}/git/refs/heads/${branchName}`);
  const branchResponse = await fetch(branchUrl.toString(), {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github+json' },
  });
  if (branchResponse.status === 404) {
    const createUrl = new URL(`${BASE_URL}/repos/${owner}/${repo}/git/refs`);
    const createResponse = await fetch(createUrl.toString(), {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: `refs/heads/${branchName}`, sha }),
    });
    if (!createResponse.ok) {
      const errorText = await createResponse.text();
      throw new Error(`Failed to create branch: ${errorText}`);
    }
    const created = await createResponse.json() as { object: { sha: string }; url?: string };
    return { sha: created.object.sha, url: created.url ?? '' };
  }
  const branchData = await branchResponse.json() as { object: { sha: string }; url?: string };
  return { sha: branchData.object.sha, url: branchData.url ?? '' };
}

/**
 * Create a pull request
 * POST /repos/{owner}/{repo}/pulls
 */
export async function createPullRequest(
  token: string,
  owner: string,
  repo: string,
  head: string,
  base: string,
  title: string,
  body: string
): Promise<GitHubPullRequest> {
  const url = new URL(`${BASE_URL}/repos/${owner}/${repo}/pulls`);

  const response = await fetch(url.toString(), {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      head,
      base,
      title,
      body,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to create PR: ${errorText}`);
  }

  return response.json() as Promise<GitHubPullRequest>;
}

/**
 * Merge a pull request
 * PUT /repos/{owner}/{repo}/pulls/{number}/merge
 */
export async function mergePullRequest(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number
): Promise<{ merged: boolean; sha: string }> {
  const url = new URL(`${BASE_URL}/repos/${owner}/${repo}/pulls/${pullNumber}/merge`);

  const response = await fetch(url.toString(), {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      commit_title: null,
      commit_message: null,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to merge PR: ${errorText}`);
  }

  return response.json() as Promise<{ merged: boolean; sha: string }>;
}

/**
 * Get PR status (check if exists, get current state)
 * GET /repos/{owner}/{repo}/pulls/{number}
 */
export async function getPullRequest(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number
): Promise<GitHubPullRequest> {
  const url = new URL(`${BASE_URL}/repos/${owner}/${repo}/pulls/${pullNumber}`);

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to get PR: ${errorText}`);
  }

  return response.json() as Promise<GitHubPullRequest>;
}

/**
 * Create a commit comment
 * POST /repos/{owner}/{repo}/issues/{issue_number}/comments
 * (Also works for PR comments via /pulls/{pull_number}/comments)
 */
export async function createCommitComment(
  token: string,
  owner: string,
  repo: string,
  commentId: number,
  body: string
): Promise<void> {
  const url = new URL(`${BASE_URL}/repos/${owner}/${repo}/issues/${commentId}/comments`);

  await fetch(url.toString(), {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      body,
    }),
  });
}