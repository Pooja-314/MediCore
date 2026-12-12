"use client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qs, type Paged } from "@/lib/api";

export function useList<T = any>(key: string, path: string, params: Record<string, unknown> = {}, enabled = true) {
  return useQuery<Paged<T>>({
    queryKey: [key, params],
    queryFn: async () => {
      const r = await api<any>(`${path}${qs(params)}`);
      return Array.isArray(r) ? { data: r } : r;
    },
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useItem<T = any>(key: string, path: string | null) {
  return useQuery<T>({ queryKey: [key, path], queryFn: () => api<T>(path!), enabled: !!path });
}

export function useMutate<TBody = any, TRes = any>(fn: (b: TBody) => Promise<TRes>, invalidate: string[] = []) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => invalidate.forEach((k) => qc.invalidateQueries({ queryKey: [k] })) });
}
