import { createFileRoute } from "@tanstack/react-router";
import { Card, CardDescription, CardHeader } from "@/components/ui/card";

export const Route = createFileRoute("/")({
    component: Home,
});

function Home() {
    return (
        <main className="mx-auto pt-12">
            <Card className="text-center p-6">
                <CardHeader className="text-6xl tracking-tight font-bold">
                    Welcome to Demoer
                </CardHeader>
                <CardDescription>
                    Hands-on, containerized tutorials you can run right in your
                    browser.
                </CardDescription>
            </Card>
        </main>
    );
}
