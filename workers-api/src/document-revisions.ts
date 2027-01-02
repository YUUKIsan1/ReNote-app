import type { PoolClient } from "pg";
import { ProtectionError } from "./content-protection.ts";
import { DocumentConflictError, DocumentNotFoundError, expectedDocumentVersion, queryDocumentShow } from "./documents.ts";

type Client = Pick<PoolClient, "query">;
type Source = "manual" | "bot" | "sync" | "restore";

async function revisionOwner(client: Client, userId: string) {
  await client.query("SELECT set_config('renote.revision_user_id', $1, true)", [userId]);
}

// The caller holds the document row lock. Keep the body in Postgres even for
// bot appends. The insert trigger handles duplicate and ten-minute coalescing.
export async function recordDocumentRevision(client: Client, userId: string, id: string, source: Source) {
  await revisionOwner(client, userId);
  await client.query(`INSERT INTO document_revisions (document_id,user_id,title,excerpt,source)
    SELECT id,user_id,title,excerpt,$3 FROM documents
    WHERE user_id=$1 AND id=$2 AND content_format='page' AND NOT protection_enabled`, [userId, id, source]);
}

const latest = "ORDER BY created_at DESC, document_revisions.id DESC LIMIT 50";
const fields = "id::text, source, created_at, title";

function checkId(value: string, documentId: string) {
  if (!/^[0-9]{1,19}$/.test(value) || BigInt(value) > 9223372036854775807n) throw new DocumentNotFoundError(documentId);
}

async function findRevision(client: Client, userId: string, id: string, revisionId: string) {
  checkId(revisionId, id);
  const { rows } = await client.query(`SELECT ${fields}, excerpt FROM document_revisions
    WHERE user_id=$1 AND document_id=$2 AND id=$3`, [userId, id, revisionId]);
  if (!rows[0]) throw new DocumentNotFoundError(id);
  return rows[0];
}

export async function readDocumentRevisions(client: Client, userId: string, id: string, revisionId?: string) {
  checkId(id, id);
  // Use one snapshot so the current text cannot change between the protection
  // check and the revision lookup. The local GUC is cleared on commit/rollback.
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await revisionOwner(client, userId);
    const { rows: [doc] } = await client.query(`SELECT content_format, protection_enabled
      FROM documents WHERE user_id=$1 AND id=$2`, [userId, id]);
    if (!doc) throw new DocumentNotFoundError(id);
    if (doc.protection_enabled || (revisionId && doc.content_format !== "page"))
      throw new ProtectionError(409, "このドキュメントでは変更履歴を利用できません。");
    let result;
    if (doc.content_format !== "page") {
      result = { revisions: [], supported: false };
    } else if (!revisionId) {
      const { rows } = await client.query(`SELECT ${fields}, left(excerpt, 100) AS excerpt_preview
        FROM document_revisions WHERE user_id=$1 AND document_id=$2 ${latest}`, [userId, id]);
      result = { revisions: rows };
    } else {
      const revision = await findRevision(client, userId, id, revisionId);
      const { rows: [current] } = await client.query(`SELECT title, excerpt,
        to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS updated_at
        FROM documents WHERE user_id=$1 AND id=$2 AND NOT protection_enabled`, [userId, id]);
      result = { revision, current };
    }
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function restoreDocumentRevision(client: PoolClient, userId: string, id: string, revisionId: string, expected: unknown) {
  checkId(id, id);
  await client.query("BEGIN");
  try {
    await revisionOwner(client, userId);
    const { rows: [doc] } = await client.query(`SELECT content_format, protection_enabled, title, excerpt
      FROM documents WHERE user_id=$1 AND id=$2 FOR UPDATE`, [userId, id]);
    if (!doc) throw new DocumentNotFoundError(id);
    if (doc.protection_enabled || doc.content_format !== "page")
      throw new ProtectionError(409, "このドキュメントでは変更履歴を利用できません。");
    const revision = await findRevision(client, userId, id, revisionId);
    const version = expectedDocumentVersion({ expected_updated_at: expected });
    const match = await client.query("SELECT 1 FROM documents WHERE user_id=$1 AND id=$2 AND updated_at=$3::timestamp", [userId, id, version]);
    if (!match.rowCount) throw new DocumentConflictError();
    if (revision.title !== doc.title || revision.excerpt !== doc.excerpt) {
      await recordDocumentRevision(client, userId, id, "restore");
      await client.query(`UPDATE documents SET title=$3, excerpt=$4,
        updated_at=GREATEST(clock_timestamp() AT TIME ZONE 'UTC', updated_at + interval '1 microsecond')
        WHERE user_id=$1 AND id=$2`, [userId, id, revision.title, revision.excerpt]);
    }
    const payload = await queryDocumentShow(client, userId, id);
    await client.query("COMMIT");
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
