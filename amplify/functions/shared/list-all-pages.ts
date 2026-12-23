export type PaginatedData<T> = {
  data: Array<T>;
  nextToken?: string | null;
  errors?: ReadonlyArray<{ message?: string | null }> | null;
};

export async function listAllPages<T>(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<T>>,
  failureMessage: string,
): Promise<Array<T>> {
  const rows: Array<T> = [];
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    rows.push(...page.data);
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Pagination returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  return rows;
}
