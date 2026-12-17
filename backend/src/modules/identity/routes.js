const express = require('express');

/** Identity and Accounts (PA3 Figure 3.3): UC-01 profile after login; UC-02 account management later. */
function identityRoutes() {
  const router = express.Router();

  // UC-01 step 7: after Supabase sign-in the client asks who the user is and which role they have.
  router.get('/me', (req, res) => {
    const { userId, teamId, email, role, fullName } = req.user;
    res.json({ userId, teamId, email, role, fullName });
  });

  return router;
}

module.exports = identityRoutes;
