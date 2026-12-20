/** A read-only audit must also reject indirect SET ROLE access to maintenance. */
export async function assertNoAuditMaintenance(pool, kind) {
  const row = (await pool.query(`SELECT
    coalesce(has_function_privilege(current_user,to_regprocedure('public.prune_audit_logs()'),'EXECUTE'),false) AS can_purge,
    EXISTS(SELECT 1 FROM pg_catalog.pg_roles r
      WHERE r.rolname IN ('renote_audit_purge_owner','renote_audit_scheduler')
        AND pg_has_role(current_user,r.oid,'MEMBER')) AS maintenance_member`)).rows[0];
  if (row?.can_purge !== false || row?.maintenance_member !== false)
    throw new Error(`${kind} database audit: audit maintenance privilege is present`);
}
