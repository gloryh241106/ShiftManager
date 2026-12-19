/** UC-02: a Manager manages the Employee accounts of their own team (FR-19, BR-01). */
const crypto = require('crypto');
const { recordAudit } = require('../../audit');
const { HttpError, badRequest, conflict, forbidden } = require('../../errors');
const { POSITIONS } = require('../scheduling/catalog');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const READ_COMMITTED = 'isolation level read committed';
const duplicateEmail = () => conflict('EMAIL_IN_USE', 'An account with this email address already exists.');
const provisioningFailed = () =>
  new HttpError(502, 'PROVISIONING_FAILED', 'The account could not be created. Nothing was saved; please try again.');

/** Changes whenever the shown account changes, so an outdated edit can be rejected (UC-02 E5). */
const revisionOf = (a) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([a.full_name, a.qualifications, a.target_hours_per_week, a.is_active]))
    .digest('hex')
    .slice(0, 16);

const view = (a) => ({
  userId: a.user_id,
  email: a.email,
  fullName: a.full_name,
  qualifications: a.qualifications,
  targetHoursPerWeek: a.target_hours_per_week,
  isActive: a.is_active,
  revision: revisionOf(a),
});

function readProfile(body) {
  const errors = {};
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  if (!fullName || fullName.length > 100) errors.fullName = 'Enter a name (at most 100 characters).';
  const given = Array.isArray(body.qualifications) ? body.qualifications : [];
  const qualifications = POSITIONS.filter((p) => given.includes(p));
  if (qualifications.length === 0 || given.some((q) => !POSITIONS.includes(q))) {
    errors.qualifications = 'Select at least one work qualification.';
  }
  const { targetHoursPerWeek } = body;
  if (!Number.isInteger(targetHoursPerWeek) || targetHoursPerWeek < 0 || targetHoursPerWeek > 48) {
    errors.targetHoursPerWeek = 'Enter the weekly target hours as a whole number from 0 to 48.';
  }
  return { errors, profile: { fullName, qualifications, targetHoursPerWeek } };
}

function failOn(errors) {
  if (Object.keys(errors).length > 0) throw badRequest(Object.values(errors).join(' '), { fields: errors });
}

/** AC-25: the role and team are fixed; a request that asks for others is refused, not silently corrected. */
function refuseElevation(user, body) {
  if (body.role !== undefined && body.role !== 'EMPLOYEE') throw forbidden('Only Employee accounts can be managed here.');
  if (body.teamId !== undefined && body.teamId !== user.teamId) throw forbidden('Accounts can only be managed in your own team.');
}

const selectAccounts = (sql, condition) => sql`
  select u.user_id, u.email, u.is_active, p.full_name, p.qualifications, p.target_hours_per_week
  from users u join employee_profiles p on p.employee_id = u.user_id
  where u.role = 'EMPLOYEE' and ${condition}`;

/** Locks an Employee account of the Manager's team; anything else is forbidden without details (AC-25). */
async function lockAccount(tx, user, userId, revision) {
  const [account] = await selectAccounts(tx, tx`u.user_id = ${userId} and u.team_id = ${user.teamId} for update of u, p`);
  if (!account) throw forbidden('This account is not an Employee account of your team.');
  if (revision !== undefined && revision !== revisionOf(account)) {
    throw conflict('STALE_ACCOUNT', 'This account changed since you opened it. Review the current values and try again.');
  }
  return account;
}

function createAccountService({ getSql, now, authAdmin }) {
  const audit = (tx, user, action, targetId, details) =>
    recordAudit(tx, { teamId: user.teamId, actorId: user.userId, action, targetId, details });

  async function list(user) {
    const sql = getSql();
    const [team] = await sql`select team_name from teams where team_id = ${user.teamId}`;
    const rows = await selectAccounts(sql, sql`u.team_id = ${user.teamId} order by p.full_name, u.user_id`);
    return { teamName: team.team_name, accounts: rows.map(view) };
  }

  async function create(user, body) {
    refuseElevation(user, body);
    const { errors, profile } = readProfile(body);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL.test(email) || email.length > 255) errors.email = 'Enter a valid email address.';
    failOn(errors);

    const sql = getSql();
    const [existing] = await sql`select 1 from users where lower(email) = ${email}`;
    if (existing) throw duplicateEmail();

    let invitation;
    try {
      invitation = await authAdmin.invite(email);
    } catch (err) {
      if (err.code === 'email_exists') throw duplicateEmail();
      console.error(err);
      throw provisioningFailed();
    }

    try {
      await sql.begin(READ_COMMITTED, async (tx) => {
        const at = new Date(now());
        await tx`
          insert into users (user_id, team_id, email, role)
          values (${invitation.userId}, ${user.teamId}, ${email}, 'EMPLOYEE')`;
        // A new Employee has no earlier hours in ShiftManager, so the verified history starts and ends today.
        await tx`
          insert into employee_profiles (employee_id, full_name, qualifications, target_hours_per_week,
            history_verified_from, history_verified_through)
          values (${invitation.userId}, ${profile.fullName}, ${tx.json(profile.qualifications)},
            ${profile.targetHoursPerWeek}, ${at}, ${at})`;
        await audit(tx, user, 'ACCOUNT_CREATED', invitation.userId, { email, ...profile });
      });
    } catch (err) {
      // Two identical requests at once: the other one created the account, so its Auth user must stay (NFR-05).
      if (err.code === '23505') throw duplicateEmail();
      // UC-02 E4: without a profile the login has no access; remove it so that the Manager can retry.
      console.error(err);
      await authAdmin
        .remove(invitation.userId)
        .catch((e) => console.error('Auth user left without a profile:', invitation.userId, e));
      throw provisioningFailed();
    }
    return { passwordLink: { token: invitation.token, type: invitation.type }, ...(await list(user)) };
  }

  async function update(user, userId, body) {
    refuseElevation(user, body);
    const { errors, profile } = readProfile(body);
    failOn(errors);
    if (typeof body.revision !== 'string') throw badRequest('revision is required.');
    await getSql().begin(READ_COMMITTED, async (tx) => {
      const before = await lockAccount(tx, user, userId, body.revision);
      await tx`
        update employee_profiles
        set full_name = ${profile.fullName}, qualifications = ${tx.json(profile.qualifications)},
          target_hours_per_week = ${profile.targetHoursPerWeek}
        where employee_id = ${userId}`;
      await audit(tx, user, 'ACCOUNT_UPDATED', userId, { before: view(before), after: profile });
    });
    return list(user);
  }

  /** A2/A3: history stays; only access changes. Returns how many future shifts still name the Employee. */
  async function setActive(user, userId, { isActive, revision }) {
    if (typeof isActive !== 'boolean' || typeof revision !== 'string') throw badRequest('isActive and revision are required.');
    const upcomingShifts = await getSql().begin(READ_COMMITTED, async (tx) => {
      await lockAccount(tx, user, userId, revision);
      await tx`update users set is_active = ${isActive} where user_id = ${userId}`;
      await audit(tx, user, isActive ? 'ACCOUNT_ACTIVATED' : 'ACCOUNT_DEACTIVATED', userId);
      const [{ n }] = await tx`
        select count(*)::int as n from shift_assignments a
        join published_schedule_versions v on v.version_id = a.version_id
        where v.is_current and a.employee_id = ${userId} and a.effective_start > ${new Date(now())}`;
      return n;
    });
    return { upcomingShifts, ...(await list(user)) };
  }

  async function passwordLink(user, userId) {
    const email = await getSql().begin(READ_COMMITTED, async (tx) => {
      const account = await lockAccount(tx, user, userId);
      if (!account.is_active) throw conflict('ACCOUNT_INACTIVE', 'Activate the account first.');
      await audit(tx, user, 'PASSWORD_LINK_ISSUED', userId);
      return account.email;
    });
    return { passwordLink: await authAdmin.recovery(email) };
  }

  return { list, create, update, setActive, passwordLink };
}

module.exports = { createAccountService };
