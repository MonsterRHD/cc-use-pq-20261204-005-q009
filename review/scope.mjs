import { runOf } from '../admission/runs.mjs';
import { auditor, member, projectOf } from '../policy/roster.mjs';
import {
  choose, code, digest, ensure, number, own, shape, text, time,
} from '../policy/values.mjs';

// 外地复核获准核查的五类关键事实，与任务要求逐项对应。
export const FACT_CATEGORIES = ['approval', 'profile', 'continuity', 'cases', 'cleanup'];
export const FACT_LABELS = {
  approval: '独立批准',
  profile: '实际画像',
  continuity: '观察连续性',
  cases: '差异处置',
  cleanup: '清理结论',
};
export const REVIEW_FORMAT = 'review-material-v1';

// 范围批准：由项目内独立复核人办理，且不得是方案作者或工作区运行人。
// 这张具名票（grant）是后续出具材料的唯一授权范围。
export function grantReview(state, actor, raw, now) {
  shape(raw, ['kind', 'grant', 'project', 'run', 'party', 'purpose', 'facts', 'until', 'note']);
  const grantId = code(raw.grant, '发放票号');
  const project = projectOf(state, raw.project);
  const run = runOf(state, raw.run);
  ensure(run.project === project.id, 'grant_scope', '复核工作区不属于指定项目');
  member(state, actor, 'reviewer', project.id);
  const plan = own(state.plans, run.plan);
  ensure(plan, 'plan_missing', '工作区缺少批准方案');
  ensure(actor !== plan.author && actor !== run.operator,
    'grant_independence', '范围批准须由独立于方案作者和运行人的复核人办理');
  const categories = requireCategories(raw.facts);
  const party = code(raw.party, '外地复核人员代号');
  const purpose = text(raw.purpose, '复核用途', 160);
  const note = text(raw.note, '范围说明', 300);
  const until = raw.until === null ? null : time(raw.until);
  ensure(until === null || until > now, 'grant_period', '发放票有效期须晚于办理时点');
  ensure(!own(state.reviewGrants, grantId), 'grant_exists', '发放票号已登记，原编号重试须走原请求');
  state.reviewGrants[grantId] = {
    id: grantId, project: project.id, run: run.id, party, purpose, facts: categories,
    until, note, by: actor, at: now, revoked: null, issued: [],
  };
  return {
    grant: grantId, status: 'granted', party,
    scope: { project: project.id, run: run.id, facts: categories },
  };
}

function requireCategories(raw) {
  ensure(Array.isArray(raw) && raw.length >= 1 && raw.length <= FACT_CATEGORIES.length,
    'grant_facts', '须至少选择一类获准核查事实');
  const seen = new Set();
  const categories = [];
  for (const item of raw) {
    const category = choose(item, FACT_CATEGORIES, '核查类别');
    ensure(!seen.has(category), 'grant_facts', '核查类别重复');
    seen.add(category);
    categories.push(category);
  }
  return categories;
}

// 撤回具名发放：原范围批准人或全站审计员可办理。撤回后旧票不能再领取新材料，
// 但已经出具并交付的证据包是离线可验的快照，不受撤回影响。
export function revokeReview(state, actor, raw, now) {
  shape(raw, ['kind', 'grant', 'reason']);
  const grantId = code(raw.grant, '发放票号');
  const grant = own(state.reviewGrants, grantId);
  ensure(grant, 'grant_missing', '发放票不存在');
  let siteAuditor = false;
  try {
    auditor(state, actor);
    siteAuditor = true;
  } catch {
    siteAuditor = false;
  }
  ensure(actor === grant.by || siteAuditor, 'revoke_authority', '仅原范围批准人或全站审计员可撤回发放');
  ensure(!grant.revoked, 'grant_revoked', '发放票已撤回，不能重复撤回');
  const reason = text(raw.reason, '撤回原因', 300);
  grant.revoked = { by: actor, at: now, reason };
  return { grant: grant.id, status: 'revoked', at: now, reason };
}

// 出具承诺登记：材料覆盖树根与台账前缀覆盖根写入流水，锚定到原台账哈希链。
// 只有全站审计员可以办理出具（与归档同等级别的可信出具职责）。
export function issueReview(state, actor, raw, now) {
  shape(raw, ['kind', 'grant', 'issue', 'factRoot', 'factCount', 'ledgerThrough', 'ledgerRoot']);
  auditor(state, actor);
  const grantId = code(raw.grant, '发放票号');
  const grant = own(state.reviewGrants, grantId);
  ensure(grant, 'grant_missing', '发放票不存在');
  ensure(!grant.revoked, 'grant_revoked', '发放票已撤回，不能依据旧票重新领取');
  if (grant.until !== null) ensure(now <= grant.until, 'grant_expired', '发放票已过约定有效期');
  const issueId = code(raw.issue, '出具编号');
  ensure(!own(state.reviewIssues, issueId) && !grant.issued.includes(issueId),
    'issue_exists', '出具编号已使用');
  const factRoot = digest(raw.factRoot);
  const ledgerRoot = digest(raw.ledgerRoot);
  const factCount = number(raw.factCount, 1, 10_000, '事实叶子数');
  const ledgerThrough = number(raw.ledgerThrough, 1, Number.MAX_SAFE_INTEGER, '台账覆盖位置');
  const record = {
    id: issueId, grant: grantId, actor, at: now,
    factRoot, factCount, ledgerThrough, ledgerRoot,
  };
  state.reviewIssues[issueId] = record;
  grant.issued.push(issueId);
  return { issue: issueId, grant: grantId, status: 'issued', factRoot, ledgerThrough };
}
