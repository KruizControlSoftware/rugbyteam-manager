export type PaginatedData<T> = {
  data: Array<T>;
  nextToken?: string | null;
  errors?: ReadonlyArray<{ message?: string | null }> | null;
};

export async function* listPages<T>(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<T>>,
  failureMessage: string,
) {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    yield page.data;
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Pagination returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
}

export async function listAllPages<T>(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<T>>,
  failureMessage: string,
): Promise<Array<T>> {
  const rows: Array<T> = [];
  for await (const page of listPages(fetchPage, failureMessage)) {
    rows.push(...page);
  }
  return rows;
}
