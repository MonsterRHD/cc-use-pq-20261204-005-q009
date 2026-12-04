import { ensure, hash } from '../policy/values.mjs';

// 覆盖树使用的叶子均为已经计算好的 SHA-256 摘要。
// 节点采用域分隔前缀，避免与台账事件摘要的预影像混淆。
export function nodeHash(left, right) {
  return hash({ m: 'review-merkle-node-v1', left, right });
}

// 对有序叶子列表计算根；奇数个叶子时最后一个节点与自身配对。
export function merkleRoot(leaves) {
  ensure(Array.isArray(leaves) && leaves.length > 0, 'merkle_empty', '覆盖树不能为空');
  let level = leaves.slice();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(nodeHash(level[i], level[i + 1] ?? level[i]));
    }
    level = next;
  }
  return level[0];
}

// 生成某叶子的包含路径；path 元素的 side 表示兄弟节点位于当前节点的哪一侧。
export function merkleProof(leaves, index) {
  ensure(Number.isInteger(index) && index >= 0 && index < leaves.length,
    'merkle_index', '覆盖树叶子位置无效');
  const path = [];
  let level = leaves.slice();
  let i = index;
  while (level.length > 1) {
    const isRightChild = i % 2 === 1;
    const sibling = isRightChild ? level[i - 1] : (level[i + 1] ?? level[i]);
    path.push({ side: isRightChild ? 'left' : 'right', hash: sibling });
    const next = [];
    for (let j = 0; j < level.length; j += 2) {
      next.push(nodeHash(level[j], level[j + 1] ?? level[j]));
    }
    level = next;
    i = Math.floor(i / 2);
  }
  return path;
}

export function verifyMerkleProof(leafHash, path, root) {
  let current = leafHash;
  for (const step of path) {
    ensure(step && /^[a-f0-9]{64}$/.test(step.hash), 'merkle_proof', '覆盖路径摘要无效');
    current = step.side === 'right' ? nodeHash(current, step.hash) : nodeHash(step.hash, current);
  }
  return current === root;
}
