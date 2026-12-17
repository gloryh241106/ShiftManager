/** Reads application accounts (table users, PA3 Table 5.1). */
function createAccountRepository(getSql) {
  return {
    async findById(userId) {
      const sql = getSql();
      const rows = await sql`
        select u.user_id, u.team_id, u.email, u.role, u.is_active, p.full_name
        from users u
        left join employee_profiles p on p.employee_id = u.user_id
        where u.user_id = ${userId}`;
      if (rows.length === 0) return null;
      const row = rows[0];
      return {
        userId: row.user_id,
        teamId: row.team_id,
        email: row.email,
        role: row.role,
        isActive: row.is_active,
        fullName: row.full_name,
      };
    },
  };
}

module.exports = { createAccountRepository };
