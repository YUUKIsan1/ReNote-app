const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

export function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

export function errorResponse(code: string, message: string, status: number): Response {
  return json({ error: { code, message } }, status);
}

// Byte-capped request body readers. A declared Content-Length over the budget
// is rejected without touching the stream; otherwise bytes are counted while
// reading, so absent or understated lengths still stop at maxBytes. Both
// return the payload or a ready-made error Response, so callers write:
//   const body = await readJsonBody(request, LIMIT);
//   if (body instanceof Response) return body;
// Stream read failures map to the same 400 the old request.json() try/catch
// produced, so the error contract for JSON endpoints is unchanged.
export async function readTextBody(request: Request, maxBytes: number): Promise<string | Response> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return errorResponse("payload_too_large", "Request body too large", 413);
  }
  const stream = request.body;
  if (!stream) return "";
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let received = 0;
  let tooLarge = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) { tooLarge = true; break; }
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (tooLarge) return errorResponse("payload_too_large", "Request body too large", 413);
  chunks.push(decoder.decode());
  return chunks.join("");
}

export async function readJsonBody(request: Request, maxBytes: number, allowEmpty = false): Promise<unknown> {
  try {
    const text = await readTextBody(request, maxBytes);
    if (text instanceof Response) return text;
    if (allowEmpty && !text.trim()) return {};
    return JSON.parse(text);
  } catch {
    return errorResponse("bad_request", "Invalid JSON", 400);
  }
}
