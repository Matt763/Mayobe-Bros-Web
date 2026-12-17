// The last owner can never be demoted, deactivated or deleted. This is a SQL condition on the `users` row being changed, put into
// every statement that changes a person's role, active flag or existence, so the check and the change are ONE statement
// (nothing can happen between them, also with two requests at the same moment): the row may change only while another ACTIVE
// owner exists, or when it is not an owner at all. The routes also refuse an owner as a target (403); this is the second lock.
export const NOT_LAST_OWNER = "(users.role != 'owner' OR EXISTS (SELECT 1 FROM users o WHERE o.role = 'owner' AND o.active = 1 AND o.id != users.id))";
