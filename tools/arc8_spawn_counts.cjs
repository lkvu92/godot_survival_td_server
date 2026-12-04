'use strict';

const BOSS_TARGETS = [4, 4, 6, 6, 8, 8, 9, 9, 12, 12, 13, 13, 16, 16, 18, 18, 20, 20, 22, 7];
const REGULAR_TARGETS = [4, 4, 6, 6, 8, 8, 9, 9, 12, 12, 13, 13, 16, 16, 16, 16, 18, 20, 22, 13];

function rebalance(entries, waveIndex, bossStage) {
  const original = entries.map(row => ({...row}));
  const rows = entries.map(row => ({...row}));
  const target = (bossStage ? BOSS_TARGETS : REGULAR_TARGETS)[waveIndex];
  if (target === undefined || !rows.length) throw Error('Invalid Arc 8 wave');
  const bossIndexes = rows.flatMap((row, i) => row.boss ? [i] : []);
  if (bossIndexes.length > 1 || bossIndexes.some(i => rows[i].count !== 1)) throw Error('Unexpected boss count');
  const ordinary = rows.flatMap((row, i) => row.boss ? [] : [i]);
  if (!ordinary.length) throw Error('No ordinary Arc 8 enemies');
  const beforeCount = rows.reduce((n, row) => n + row.count, 0);
  if (beforeCount > target) throw Error('Refusing to remove Arc 8 enemies');
  for (let added = beforeCount; added < target; added++) {
    const smallest = Math.min(...ordinary.map(i => rows[i].count));
    const eligible = ordinary.filter(i => rows[i].count === smallest);
    rows[eligible[(added + waveIndex) % eligible.length]].count++;
  }
  const oldExp = original.reduce((n, row) => n + row.count * row.exp, 0);
  const bossExp = bossIndexes.reduce((n, i) => n + rows[i].exp, 0);
  const remaining = oldExp - bossExp;
  const ordinaryCount = target - bossIndexes.length;
  const baseExp = Math.floor(remaining / ordinaryCount);
  if (baseExp < 1) throw Error('Arc 8 EXP budget too small');
  for (const i of ordinary) rows[i].exp = baseExp;
  let gap = remaining - ordinaryCount * baseExp;
  while (gap > 0) {
    const choice = ordinary.filter(i => rows[i].count <= gap).sort((a, b) => rows[b].count - rows[a].count)[0];
    if (choice === undefined) break;
    rows[choice].exp++;
    gap -= rows[choice].count;
  }
  const afterExp = rows.reduce((n, row) => n + row.count * row.exp, 0);
  if (Math.abs(afterExp - oldExp) > 2) throw Error('Arc 8 wave EXP budget drift');
  if (rows.reduce((n, row) => n + row.count, 0) !== target) throw Error('Arc 8 wave count mismatch');
  return {rows, beforeCount, afterCount: target, beforeExp: oldExp, afterExp};
}

module.exports = {BOSS_TARGETS, REGULAR_TARGETS, rebalance};
