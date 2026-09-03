/**
 * Cursor pagination.
 *
 * `list()` returns a value that is **both** awaitable and async-iterable:
 *
 * ```ts
 * const page = await channels.connections.list();      // one page
 * for await (const c of channels.connections.list()) {} // every page, lazily
 * ```
 */

export interface CursorPageResponse<T> {
  data: T[];
  nextCursor: string | null;
}

export class CursorPage<T> implements CursorPageResponse<T> {
  readonly data: T[];
  readonly nextCursor: string | null;

  /** @internal */
  private readonly fetchPage: (cursor: string) => Promise<CursorPage<T>>;

  constructor(data: T[], nextCursor: string | null, fetchPage: (cursor: string) => Promise<CursorPage<T>>) {
    this.data = data;
    this.nextCursor = nextCursor;
    this.fetchPage = fetchPage;
  }

  hasNextPage(): boolean {
    return this.nextCursor !== null && this.data.length > 0;
  }

  async getNextPage(): Promise<CursorPage<T>> {
    if (!this.nextCursor) throw new Error('no next page: nextCursor is null');
    return this.fetchPage(this.nextCursor);
  }

  /** Iterates the items of this page and every page after it. */
  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    let page: CursorPage<T> = this;
    for (;;) {
      for (const item of page.data) yield item;
      if (!page.hasNextPage()) return;
      page = await page.getNextPage();
    }
  }
}

/** Awaitable + async-iterable handle returned by every `list()`. */
export class CursorPagePromise<T> implements PromiseLike<CursorPage<T>>, AsyncIterable<T> {
  private readonly promise: Promise<CursorPage<T>>;

  constructor(promise: Promise<CursorPage<T>>) {
    this.promise = promise;
  }

  then<TResult1 = CursorPage<T>, TResult2 = never>(
    onfulfilled?: ((value: CursorPage<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.promise.then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<CursorPage<T> | TResult> {
    return this.promise.catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<CursorPage<T>> {
    return this.promise.finally(onfinally);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    const page = await this.promise;
    yield* page;
  }

  /** Drains every page into a single array. Careful with large accounts. */
  async all(): Promise<T[]> {
    const out: T[] = [];
    for await (const item of this) out.push(item);
    return out;
  }
}
