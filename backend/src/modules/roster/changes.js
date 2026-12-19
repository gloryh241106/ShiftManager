const intervalOf = (a) => `${new Date(a.effective_start).getTime()}-${new Date(a.effective_end).getTime()}`;

/** Labels one Employee's assignments against an earlier version (FR-10): NEW, CHANGED or CANCELLED. */
function changesBetween(before, after) {
  const beforeBySlot = new Map(before.map((a) => [a.slot_id, a]));
  const afterSlots = new Set(after.map((a) => a.slot_id));
  const changes = before.filter((a) => !afterSlots.has(a.slot_id)).map((a) => ({ ...a, type: 'CANCELLED' }));
  for (const a of after) {
    const old = beforeBySlot.get(a.slot_id);
    if (!old) changes.push({ ...a, type: 'NEW' });
    else if (old.position !== a.position || intervalOf(old) !== intervalOf(a)) changes.push({ ...a, type: 'CHANGED' });
  }
  return changes.sort((a, b) => new Date(a.effective_start) - new Date(b.effective_start));
}

module.exports = { changesBetween };
