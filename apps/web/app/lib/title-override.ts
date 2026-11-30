export async function saveTitleOverride(
  shareableId: string,
  value: string,
): Promise<boolean> {
  const trimmed = value.trim()
  const response = await fetch(
    `/api/shareables/${encodeURIComponent(shareableId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ titleOverride: trimmed === '' ? null : trimmed }),
    },
  )
  return response.ok
}
