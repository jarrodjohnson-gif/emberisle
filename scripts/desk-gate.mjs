import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { model } from './auto-merge-eligible.mjs';

const isReview = ({ body, author_association }) => ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(author_association) && body?.includes('<!-- review-desk -->');

// The verdict of one desk review, or null when its footer is not complete. Model names compare as auto-merge compares them.
function verdict({ body }) {
  const match = body.match(/Reviewer:\s*([^·\r\n]+?)\s*·\s*Builder:\s*([^·\r\n]+?)\s*·\s*Head:\s*([0-9a-f]{40})(?=\s|$)/i);
  if (!match || !model(match[1]) || !model(match[2])) return null;
  const head = match[3].toLowerCase();
  const heading = body.split('<!-- review-desk -->', 2)[1].split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '').trim() || '';
  const cleanHeading = /^(?:clean[.!]?|(?:re-)?review of (?:pr\s+#\d+|head\s+[0-9a-f]{7,40}):\s*clean[.!]?|(?:re-)?review of pr\s+#\d+\s*\(clean\)[.!]?)$/i.test(heading)
    || /^(?:re-)?review of pr\s+#\d+\s*\(clean\)[.!](?:\s|$)/i.test(heading);
  const cleanMarker = [...body.matchAll(/<!--\s*review-desk:\s*clean\s+([0-9a-f]{40})\s*-->/gi)]
    .some((marker) => marker[1].toLowerCase() === head);
  return { reviewer: model(match[1]), builder: model(match[2]), head, clean: cleanHeading || cleanMarker };
}

// Only the newest desk review counts: when its footer is not complete, an older review never stands in for it.
export function deskGate(pr, comments) {
  const review = [...comments].reverse().find(isReview);
  const footer = review && verdict(review);
  if (pr.draft) return { state: 'failure', description: 'Draft PR cannot pass the desk gate' };
  if (!footer) return { state: 'failure', description: 'No complete desk review footer' };
  if (!footer.clean) return { state: 'failure', description: 'Desk review is not clean' };
  if (footer.head !== pr.head.sha.toLowerCase()) return { state: 'failure', description: 'Desk review is for a different head' };
  if (footer.reviewer === footer.builder) return { state: 'failure', description: 'Reviewer and builder are the same model' };
  return { state: 'success', description: 'Different-model desk review matches this head' };
}

export async function run({ event, eventName, repository, token, apiUrl = 'https://api.github.com', fetchImpl = fetch }) {
  const number = eventName === 'issue_comment' ? (event.issue.pull_request && event.issue.number) : event.pull_request?.number;
  if (!number) return;
  const base = `${apiUrl}/repos/${repository}`;
  async function request(path, options = {}) {
    const response = await fetchImpl(`${base}${path}`, {
      ...options,
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', ...options.headers },
    });
    if (!response.ok) throw new Error(`GitHub API ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  }
  const pr = await request(`/pulls/${number}`);
  if (pr.state !== 'open') return;
  const comments = [];
  for (let page = 1; ; page++) {
    const items = await request(`/issues/${number}/comments?per_page=100&page=${page}`);
    comments.push(...items);
    if (items.length < 100) break;
  }
  const result = deskGate(pr, comments);
  await request(`/statuses/${pr.head.sha}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...result, context: 'desk-gate' }),
  });
  console.log(`desk-gate: PR #${number} head ${pr.head.sha}: ${result.state} — ${result.description}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  await run({ event, eventName: process.env.GITHUB_EVENT_NAME, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN, apiUrl: process.env.GITHUB_API_URL });
}
