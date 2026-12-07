import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const metrics = {
  commit: { field: 'commitContributionsByRepository', label: 'COMMITS', color: '#B3F4D9' },
  pr: { field: 'pullRequestContributionsByRepository', label: 'PRS OPENED', color: '#C9B6FF' },
  issue: { field: 'issueContributionsByRepository', label: 'ISSUES OPENED', color: '#FFCF93' },
  review: { field: 'pullRequestReviewContributionsByRepository', label: 'PR REVIEWS', color: '#A9CCFF' },
};
const types = Object.keys(metrics);
const dayMs = 86_400_000;
const period = 30;
const emptyCounts = () => ({ commit: 0, pr: 0, issue: 0, review: 0 });
const dateKey = date => date.toISOString().slice(0, 10);

export function buildActivity(user, from, to, collection) {
  const firstDay = Date.parse(from + 'T00:00:00Z');
  const buckets = Array.from({ length: period }, (_, index) => ({
    date: dateKey(new Date(firstDay + index * dayMs)),
    ...emptyCounts(),
  }));
  const days = new Map(buckets.map(bucket => [bucket.date, bucket]));
  const totals = emptyCounts();

  for (const [type, { field }] of Object.entries(metrics)) {
    const repositories = collection[field];
    if (repositories.length === 100) throw new Error('GitHub returned the maximum number of repositories.');
    for (const { repository, contributions } of repositories) {
      if (repository.isPrivate) continue;
      if (contributions.pageInfo.hasNextPage) throw new Error('GitHub returned a partial contribution list.');
      for (const entry of contributions.nodes) {
        const day = days.get(entry.occurredAt.slice(0, 10));
        if (!day) continue;
        const count = type === 'commit' ? entry.commitCount : 1;
        day[type] += count;
        totals[type] += count;
      }
    }
  }

  return { series: { user, from, to, granularity: 'day', buckets }, totals };
}

function getPublicActivity(user, from, now) {
  const fields = Object.entries(metrics).map(([type, { field }]) => `
    ${field}(maxRepositories: 100) {
      repository { isPrivate }
      contributions(first: 100) {
        pageInfo { hasNextPage }
        nodes { occurredAt ${type === 'commit' ? 'commitCount' : ''} }
      }
    }`).join('\n');
  const query = `query($user: String!, $from: DateTime!, $to: DateTime!) {
    user(login: $user) { contributionsCollection(from: $from, to: $to) { ${fields} } }
  }`;
  const result = execFileSync('gh', [
    'api', 'graphql', '-f', `query=${query}`, '-f', `user=${user}`,
    '-f', `from=${from}T00:00:00Z`, '-f', `to=${now.toISOString()}`,
  ], { encoding: 'utf8' });
  return JSON.parse(result).data.user.contributionsCollection;
}

async function renderCard({ series, totals }, rendererPath) {
  const renderer = pathToFileURL(resolve(rendererPath, 'clean.js'));
  const shared = pathToFileURL(resolve(rendererPath, 'common.js'));
  const { renderClean } = await import(renderer.href);
  const { PALETTE, GEOMETRY } = await import(shared.href);
  let chart = renderClean(series, {
    period, granularity: 'day', cumulative: false, style: 'clean', theme: 'dark',
    types, user: series.user,
  });
  for (const type of types) chart = chart.replaceAll(PALETTE[type], metrics[type].color);
  chart = chart.replace('#0d1117', '#211B32').replace('#21262d', '#3A3151');
  const cropTop = 82;
  const plotWidth = 828;
  const plotHeight = (GEOMETRY.H - cropTop) * plotWidth / GEOMETRY.W;
  chart = chart.replace(/<svg[^>]+>/, `<svg x="36" y="162" width="${plotWidth}" height="${plotHeight}"
    viewBox="0 ${cropTop} ${GEOMETRY.W} ${GEOMETRY.H - cropTop}">`);
  const height = Math.ceil(162 + plotHeight + 11);
  const tiles = Object.entries(metrics).map(([type, { color, label }], index) => {
    const x = 36 + index * 210;
    const value = totals[type].toLocaleString('en-US');
    return `
  <g transform="translate(${x},59)">
    <rect width="198" height="99" rx="15" fill="#2F2645" stroke="#4D416A"/>
    <circle cx="21" cy="25" r="4" fill="${color}"/>
    <text x="33" y="30" fill="#E5DAFA" font-size="15" font-weight="650">${label}</text>
    <text x="17" y="78" fill="${color}" font-size="42" font-weight="750">${value}</text>
  </g>`;
  }).join('');
  const summary = types.map(type => `${metrics[type].label}: ${totals[type]}`).join(', ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${height}" viewBox="0 0 900 ${height}" role="img" aria-labelledby="title details" font-family="system-ui, 'Segoe UI', sans-serif">
  <title id="title">Public GitHub activity · Last 30 days</title>
  <desc id="details">${series.from} – ${series.to} (UTC). ${summary}.</desc>
  <rect x="1" y="1" width="898" height="${height - 2}" rx="22" fill="#211B32" stroke="#6C5A92" stroke-width="2"/>
  <text x="36" y="38" fill="#FCFAFF" font-size="19" font-weight="700">LAST 30 DAYS</text>
  <text x="864" y="38" fill="#D4C8EC" font-size="16" text-anchor="end">${series.from} — ${series.to} · UTC</text>${tiles}
  ${chart}
</svg>\n`;
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , rendererPath, output] = process.argv;
  const user = process.env.GITHUB_REPOSITORY_OWNER || 'yubin0210';
  const now = new Date();
  const from = dateKey(new Date(now.getTime() - (period - 1) * dayMs));
  const totals = getPublicActivity(user, from, now);
  const activity = buildActivity(user, from, dateKey(now), totals);
  await writeFile(output, await renderCard(activity, rendererPath));
  console.log(activity.totals);
}
