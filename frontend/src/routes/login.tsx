import { useState } from "react";
import {
    createFileRoute,
    Link,
    redirect,
    useNavigate,
} from "@tanstack/react-router";
import { toast } from "sonner";
import { authClient, fetchSession } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
    GraduationCapIcon,
    TicketIcon,
    InfoIcon,
    ClockIcon,
} from "lucide-react";

export const Route = createFileRoute("/login")({
    validateSearch: (search: Record<string, unknown>): { ended?: boolean } => ({
        ended:
            search.ended === "1" ||
            search.ended === "true" ||
            search.ended === true,
    }),
    beforeLoad: async () => {
        const session = await fetchSession();
        if (session?.user) throw redirect({ to: "/" });
    },
    component: LoginPage,
});

type Banner = { tone: "info" | "success"; text: string } | null;

function LoginPage() {
    const { ended } = Route.useSearch();
    const navigate = useNavigate();
    const [mode, setMode] = useState<"signin" | "register">("signin");
    const [name, setName] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [banner, setBanner] = useState<Banner>(null);

    const submit = async (e: React.SubmitEvent) => {
        e.preventDefault();
        setBusy(true);
        setBanner(null);
        try {
            const res =
                mode === "signin"
                    ? await authClient.signIn.email({ email, password })
                    : await authClient.signUp.email({
                          email,
                          password,
                          name: name || email,
                      });
            if (res.error) {
                const msg = res.error.message || "Authentication failed";
                // Accounts await admin approval — surface that as guidance, not a hard error.
                if (mode === "register" && /pending|approval/i.test(msg)) {
                    setBanner({
                        tone: "success",
                        text: "Account created. An administrator must approve it before you can sign in.",
                    });
                    setMode("signin");
                } else if (/pending|approval/i.test(msg)) {
                    setBanner({ tone: "info", text: msg });
                } else {
                    toast.error(msg);
                }
                return;
            }
            navigate({ to: "/" });
        } catch {
            toast.error("Authentication failed");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="flex min-h-svh items-center justify-center bg-background px-4">
            <div className="w-full max-w-sm space-y-4">
                <div className="flex items-center justify-center gap-2 text-lg font-bold tracking-tight">
                    <GraduationCapIcon className="size-5" /> Demoer
                </div>

                {ended && (
                    <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm">
                        <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <span>
                            Your class has ended. Thanks for participating!
                            You've been signed out.
                        </span>
                    </div>
                )}

                {banner && (
                    <div
                        className={
                            "flex items-start gap-2 rounded-lg border p-3 text-sm " +
                            (banner.tone === "success"
                                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                : "border-border bg-muted/50")
                        }
                    >
                        <InfoIcon className="mt-0.5 size-4 shrink-0" />
                        <span>{banner.text}</span>
                    </div>
                )}

                <Card>
                    <CardHeader>
                        <CardTitle>
                            {mode === "signin" ? "Sign in" : "Create account"}
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <form onSubmit={submit} className="space-y-4">
                            {mode === "register" && (
                                <div className="space-y-1.5">
                                    <Label htmlFor="name">Name</Label>
                                    <Input
                                        id="name"
                                        value={name}
                                        onChange={(e) =>
                                            setName(e.target.value)
                                        }
                                        placeholder="Ada Lovelace"
                                    />
                                </div>
                            )}
                            <div className="space-y-1.5">
                                <Label htmlFor="email">Email</Label>
                                <Input
                                    id="email"
                                    type="email"
                                    required
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    placeholder="you@school.edu"
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="password">Password</Label>
                                <Input
                                    id="password"
                                    type="password"
                                    required
                                    minLength={8}
                                    value={password}
                                    onChange={(e) =>
                                        setPassword(e.target.value)
                                    }
                                    placeholder="At least 8 characters"
                                />
                            </div>
                            <Button
                                type="submit"
                                className="w-full"
                                disabled={busy}
                            >
                                {busy
                                    ? "Please wait…"
                                    : mode === "signin"
                                      ? "Sign in"
                                      : "Create account"}
                            </Button>
                        </form>

                        <button
                            type="button"
                            onClick={() => {
                                setBanner(null);
                                setMode(
                                    mode === "signin" ? "register" : "signin",
                                );
                            }}
                            className="mt-4 w-full text-center text-sm text-muted-foreground hover:text-foreground"
                        >
                            {mode === "signin"
                                ? "Need an account? Register"
                                : "Already have an account? Sign in"}
                        </button>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="flex items-center justify-between gap-3 py-4">
                        <div className="flex items-center gap-2 text-sm">
                            <TicketIcon className="size-4 text-muted-foreground" />
                            <span>Joining a class?</span>
                        </div>
                        <Button
                            variant="outline"
                            size="sm"
                            render={<Link to="/join" />}
                        >
                            Enter invite code
                        </Button>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
