import { QueryClient } from "@tanstack/react-query"

export const queryClient = new QueryClient({
  defaultOptions: {
    // Pages that poll set their own interval; nothing else should refetch behind the user's back.
    queries: { refetchOnWindowFocus: false, retry: false },
  },
})
