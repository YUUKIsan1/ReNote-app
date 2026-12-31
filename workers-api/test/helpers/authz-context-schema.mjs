// Loaded only by the separate owner-contract pass in run-authz.mjs.
export function requestContextSql(file) {
  if (process.env.AUTHZ_CONTEXT_SCHEMA !== "phase2") return "";
  return [
    "GRANT SELECT ON public.memos TO renote_workers_writer,renote_prod_workers_writer;",
    ...["audit-lifecycle","bot-refresh-reuse","create-document-sheets","add-bot-document-append","add-bot-request-overnight","add-bot-request-reviews",
       "create-bot-style-settings","add-content-protection","add-bot-context-pack","add-context-index","add-context-draft-versions"]
      .map(name=>file(name+"-production.sql")),
  ].join("\n");
}
