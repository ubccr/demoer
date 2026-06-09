import { createFileRoute, redirect } from "@tanstack/react-router";
import { Card, CardDescription, CardHeader } from "@/components/ui/card";
import { authClient } from "~/lib/auth";

export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const { data } = await authClient.getSession();
    if (!data?.user) {
      throw redirect({ to: "/login", from: "/" });
    }
  },
  component: Home,
});

function Home() {
  return (
    <main className="mx-auto pt-12 max-w-md">
      <Card className="text-center p-6">
        <CardHeader className="text-6xl tracking-tight font-bold">
          Demoer
        </CardHeader>
        <CardDescription>
          Hands-on, containerized tutorials you can run right in your browser.
        </CardDescription>
      </Card>
    </main>
  );
}
