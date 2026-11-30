export async function responseJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}
