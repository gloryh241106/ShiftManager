/** Records who did what and when (UC-02 rule 6, UC-04). Call it inside the transaction of the change. */
async function recordAudit(tx, { teamId, actorId, action, targetId = null, details = {} }) {
  await tx`
    insert into audit_logs (team_id, actor_id, action, target_id, details)
    values (${teamId}, ${actorId}, ${action}, ${targetId}, ${tx.json(details)})`;
}

module.exports = { recordAudit };
