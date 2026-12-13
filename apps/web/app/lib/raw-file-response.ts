export function rawFileResponse(body: BodyInit, size: number): Response {
  return new Response(body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': 'attachment',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      'content-security-policy':
        "default-src 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  })
}
