'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Paginated } from '@re-crm/shared';

export interface TableParams<F> {
  page: number;
  pageSize: number;
  /** "-createdAt" / "name" style, as the API's `sort` parameter. */
  sort: string | undefined;
  filters: F;
}

export interface ServerTable<T, F> {
  params: TableParams<F>;
  data: Paginated<T> | null;
  loading: boolean;
  error: unknown;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  setSort: (sort: string | undefined) => void;
  /** Changing a filter goes back to page 1. */
  setFilters: (filters: F) => void;
  reload: () => void;
}

/**
 * State for a server-driven table: every change of page, sort or filter refetches, and a slow
 * stale response can never overwrite a newer one (the previous request is aborted).
 */
export function useServerTable<T, F>(
  fetcher: (params: TableParams<F>, signal: AbortSignal) => Promise<Paginated<T>>,
  initial: { filters: F; pageSize?: number; sort?: string },
): ServerTable<T, F> {
  const [params, setParams] = useState<TableParams<F>>({
    page: 1,
    pageSize: initial.pageSize ?? 20,
    sort: initial.sort,
    filters: initial.filters,
  });
  const [data, setData] = useState<Paginated<T> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start of a fetch
    setLoading(true);
    fetcherRef
      .current(params, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err);
        setLoading(false);
      });
    return () => controller.abort();
  }, [params, nonce]);

  return {
    params,
    data,
    loading,
    error,
    setPage: useCallback((page) => setParams((p) => ({ ...p, page })), []),
    setPageSize: useCallback((pageSize) => setParams((p) => ({ ...p, pageSize, page: 1 })), []),
    setSort: useCallback((sort) => setParams((p) => ({ ...p, sort, page: 1 })), []),
    setFilters: useCallback((filters) => setParams((p) => ({ ...p, filters, page: 1 })), []),
    reload: useCallback(() => setNonce((n) => n + 1), []),
  };
}
