import { ensure } from '../policy/values.mjs';
import { buildReviewBundle } from './bundle.mjs';

// 办理一次具名复核材料发放：
// 1) 从原台账重放并提取脱敏事实、计算双覆盖根；
// 2) 把覆盖承诺作为 review-issue 事件追加进同一哈希链（独立批准的 grant 已在链上）；
// 3) 取该出具事件作为材料锚点，检查点 {position,head} 即该事件位置与链摘要，
//    由可信渠道另行保管，外地复核人据此离线核验。
export function issueMaterial(ledger, params) {
  const prepared = buildReviewBundle(ledger, params);
  const recorded = ledger.record({
    request: params.issue,
    actor: params.actor,
    at: params.at,
    input: prepared.input,
  });
  ensure(!recorded.duplicate, 'issue_exists', '该出具编号已登记，不能重复出具');
  const anchor = ledger.event(recorded.position);
  const bundle = prepared.bundle;
  bundle.anchor = anchor;
  bundle.checkpoint = { position: anchor.position, head: anchor.digest };
  return { bundle, checkpoint: bundle.checkpoint, recorded };
}
