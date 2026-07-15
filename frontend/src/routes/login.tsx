import { useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useForm } from "@tanstack/react-form";
import type { AnyFieldApi } from "@tanstack/react-form";
import { toast } from "sonner";
import { authClient, fetchSession } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { ClassCodeForm } from "@/components/ClassCodeForm";
import { TicketIcon, InfoIcon, ClockIcon } from "lucide-react";
import z from "zod";

export const Route = createFileRoute("/login")({
  validateSearch: z.object({
    ended: z.boolean().default(false),
    // A one-click join link may carry the invite code; it's auto-submitted below.
    code: z.string().optional(),
  }),
  beforeLoad: async () => {
    const session = await fetchSession();
    if (session?.user) throw redirect({ to: "/" });
  },
  component: Page,
});

type Banner = { tone: "info" | "success"; text: string } | null;

// Surface a field's first validation error once it's been interacted with.
function FieldError({ field }: { field: AnyFieldApi }) {
  if (!field.state.meta.isTouched || field.state.meta.errors.length === 0) {
    return null;
  }
  const [error] = field.state.meta.errors;
  const message = typeof error === "string" ? error : error?.message;
  return <p className="text-xs text-destructive">{message}</p>;
}

function Page() {
  const { ended, code } = Route.useSearch();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"signin" | "register">("signin");
  // Code-based class login is the default; this reveals the user sign-in forms.
  const [showUserLogin, setShowUserLogin] = useState(false);
  const [banner, setBanner] = useState<Banner>(null);

  const form = useForm({
    defaultValues: { name: "", email: "", password: "" },
    onSubmit: async ({ value }) => {
      setBanner(null);
      try {
        const res =
          mode === "signin"
            ? await authClient.signIn.email({
                email: value.email,
                password: value.password,
              })
            : await authClient.signUp.email({
                email: value.email,
                password: value.password,
                name: value.name || value.email,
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
        navigate({ to: "/tutorials" });
      } catch {
        toast.error("Authentication failed");
      }
    },
  });

  return (
    <div className="flex min-h-svh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-4">
        {ended && (
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm">
            <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>
              Your class has ended. Thanks for participating! You've been signed
              out.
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

        {showUserLogin && (
        <Card>
          <CardHeader>
            <CardTitle>
              {mode === "signin" ? "Sign in" : "Create account"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                e.stopPropagation();
                form.handleSubmit();
              }}
              className="space-y-4"
            >
              {mode === "register" && (
                <form.Field name="name">
                  {(field) => (
                    <div className="space-y-1.5">
                      <Label htmlFor={field.name}>Name</Label>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        placeholder="Ada Lovelace"
                      />
                    </div>
                  )}
                </form.Field>
              )}
              <form.Field
                name="email"
                validators={{
                  onSubmit: z.string().email("Enter a valid email"),
                }}
              >
                {(field) => (
                  <div className="space-y-1.5">
                    <Label htmlFor={field.name}>Email</Label>
                    <Input
                      id={field.name}
                      name={field.name}
                      type="email"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      placeholder="you@school.edu"
                    />
                    <FieldError field={field} />
                  </div>
                )}
              </form.Field>
              <form.Field
                name="password"
                validators={{
                  onSubmit: z
                    .string()
                    .min(8, "Password must be at least 8 characters"),
                }}
              >
                {(field) => (
                  <div className="space-y-1.5">
                    <Label htmlFor={field.name}>Password</Label>
                    <Input
                      id={field.name}
                      name={field.name}
                      type="password"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      placeholder="At least 8 characters"
                    />
                    <FieldError field={field} />
                  </div>
                )}
              </form.Field>
              <form.Subscribe selector={(s) => s.isSubmitting}>
                {(isSubmitting) => (
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={isSubmitting}
                  >
                    {isSubmitting
                      ? "Please wait…"
                      : mode === "signin"
                        ? "Sign in"
                        : "Create account"}
                  </Button>
                )}
              </form.Subscribe>
            </form>

            <button
              type="button"
              onClick={() => {
                setBanner(null);
                setMode(mode === "signin" ? "register" : "signin");
              }}
              className="mt-4 w-full text-center text-sm text-muted-foreground hover:text-foreground"
            >
              {mode === "signin"
                ? "Need an account? Register"
                : "Already have an account? Sign in"}
            </button>
          </CardContent>
        </Card>
        )}

        {showUserLogin && (
          <button
            type="button"
            onClick={() => {
              setBanner(null);
              setShowUserLogin(false);
            }}
            className="flex w-full items-center justify-center gap-2 text-center text-sm text-muted-foreground hover:text-foreground"
          >
            <TicketIcon className="size-4" /> Joining a class? Enter your code
          </button>
        )}

        {!showUserLogin && (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <TicketIcon className="size-5" /> Join a class
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ClassCodeForm initialCode={code} autoSubmit={!!code} />
              </CardContent>
            </Card>

            <button
              type="button"
              onClick={() => setShowUserLogin(true)}
              className="w-full text-center text-sm text-muted-foreground hover:text-foreground"
            >
              Log in as a user
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// function Login() {
//   const navigate = useNavigate();
//   const form = useForm({
//     defaultValues: { email: "", password: "" },
//     onSubmit: async ({ value }) => {
//       let { data, error } = await authClient.signIn.email({
//         email: value.email,
//         password: value.password,
//       });

//       if (error) {
//         toast.error(error.message);
//       }

//       toast.success("Successfully authenticated.", {
//         description: `Welcome ${data?.user.name}!`,
//       });
//       navigate({ to: "/" });
//     },
//   });

//   return (
//     <div className="flex flex-col min-h-svh max-w-md mx-auto gap-4 p-8">
//       <Card className="text-center p-6">
//         <CardHeader className="text-6xl tracking-tight font-bold">
//           Demoer
//         </CardHeader>
//         <CardDescription>
//           Hands-on, containerized tutorials you can run right in your browser.
//         </CardDescription>
//       </Card>

//       <div className="flex gap-4 text-center">
//         <Card className="w-full">
//           <CardContent className="flex h-14 gap-4 justify-center items-center">
//             <CardTitle>Joining a class?</CardTitle>
//             <Button type="button">
//               Enter invite code <TicketIcon />
//             </Button>
//           </CardContent>
//         </Card>
//       </div>

//       <Card>
//         <CardHeader>
//           <CardTitle>Sign in</CardTitle>
//         </CardHeader>
//         <CardContent>
//           <form
//             className="space-y-4"
//             onSubmit={(e) => {
//               e.preventDefault();
//               e.stopPropagation();
//               form.handleSubmit();
//             }}
//           >
//             <form.Field
//               name="email"
//               validators={{
//                 onSubmit: z.string().email("Enter a valid email"),
//               }}
//             >
//               {(field) => (
//                 <div className="space-y-1.5">
//                   <Label htmlFor={field.name}>Email</Label>
//                   <Input
//                     id={field.name}
//                     name={field.name}
//                     type="email"
//                     value={field.state.value}
//                     onBlur={field.handleBlur}
//                     onChange={(e) => field.handleChange(e.target.value)}
//                     placeholder="username@example.com"
//                   />
//                   <FieldError field={field} />
//                 </div>
//               )}
//             </form.Field>
//             <form.Field
//               name="password"
//               validators={{
//                 onSubmit: z
//                   .string()
//                   .min(8, "Password must be at least 8 characters"),
//               }}
//             >
//               {(field) => (
//                 <div className="space-y-1.5">
//                   <Label htmlFor={field.name}>Password</Label>
//                   <Input
//                     id={field.name}
//                     name={field.name}
//                     type="password"
//                     value={field.state.value}
//                     onBlur={field.handleBlur}
//                     onChange={(e) => field.handleChange(e.target.value)}
//                     placeholder="At least 8 characters"
//                   />
//                   <FieldError field={field} />
//                 </div>
//               )}
//             </form.Field>
//             <form.Subscribe selector={(s) => s.isSubmitting}>
//               {(isSubmitting) => (
//                 <Button
//                   type="submit"
//                   className="w-full"
//                   disabled={isSubmitting}
//                 >
//                   {isSubmitting ? (
//                     <Loader2 className="animate-spin" />
//                   ) : (
//                     "Sign in"
//                   )}
//                 </Button>
//               )}
//             </form.Subscribe>
//           </form>
//         </CardContent>
//         <CardFooter>
//           <CardAction className="flex flex-col w-full justify-center gap-2">
//             <p className="mx-auto">Or</p>
//             <Button type="button" className="w-full" variant="secondary">
//               Register
//             </Button>
//           </CardAction>
//         </CardFooter>
//       </Card>
//     </div>
//   );
// }
