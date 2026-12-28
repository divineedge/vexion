import { useState, useEffect } from "react";
import { useLocation, useParams, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { setDefaultHeaders } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { toast } from "sonner";
import { Mail, Phone, ArrowRight, Loader2 } from "lucide-react";
import { safePortalNext } from "@/lib/portalNext";
import { portalApiUrl } from "@/lib/portalApi";

const loginSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  last4Phone: z
    .string()
    .min(4, "Enter the last 4 digits of your phone number")
    .max(4, "Enter only the last 4 digits")
    .regex(/^\d{4}$/, "Must be exactly 4 digits"),
});

type LoginForm = z.infer<typeof loginSchema>;

export default function Login() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const queryClient = useQueryClient();
  const [tenantId, setTenantId] = useState<number | null>(null);
  const [resolvedSlug, setResolvedSlug] = useState<string | null>(null);
  const [tenantLogoUrl, setTenantLogoUrl] = useState<string | null>(null);
  const [tenantName, setTenantName] = useState<string>("");
  const [isPending, setIsPending] = useState(false);
  const { slug: businessSlug } = useParams<{ slug?: string }>();
  const [businessState, setBusinessState] = useState<"none" | "loading" | "ready" | "notfound">("loading");

  const form = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", last4Phone: "" },
  });

  // Explicit company links win. A generic entry may use verified identity or
  // the last server-resolved business, but never a hardcoded tenant.
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(search);
    const emailParam = params.get("email");
    const tenantParam = params.get("tenant");
    if (emailParam) form.setValue("email", emailParam);
    setBusinessState("loading");
    setTenantId(null);
    setTenantName("");
    setTenantLogoUrl(null);
    setResolvedSlug(null);
    const lookup = async (selector?: string, headers?: Record<string, string>) => {
      const query = selector ? `?${/^\d+$/.test(selector) ? "tenantId" : "slug"}=${encodeURIComponent(selector)}` : "";
      const response = await fetch(portalApiUrl(`/api/portal/tenant-info${query}`), { headers, signal: controller.signal });
      return response.ok ? response.json() : null;
    };
    void (async () => {
      try {
        const explicit = businessSlug ?? tenantParam;
        let brand;
        if (explicit) {
          brand = await lookup(explicit);
        } else {
          const staff = localStorage.getItem("divine_edge_session_token");
          const portal = localStorage.getItem("portal_token");
          if (staff) {
            // An expired staff identity must not switch to a stale customer business.
            brand = await lookup(undefined, { "x-staff-session": staff });
          } else {
            if (portal) brand = await lookup(undefined, { "x-portal-token": portal });
            const saved = localStorage.getItem("portal_business_slug") || localStorage.getItem("portal_tenant_id");
            if (!brand && saved) brand = await lookup(saved);
          }
        }
        if (controller.signal.aborted) return;
        // Never carry another customer's session or cached records into login.
        localStorage.removeItem("portal_token");
        setDefaultHeaders({ "x-portal-token": "", "x-tenant-id": "" });
        queryClient.clear();
        if (!brand?.tenantId) {
          setBusinessState(explicit ? "notfound" : "none");
          return;
        }
        setTenantId(brand.tenantId);
        setResolvedSlug(brand.slug ?? null);
        setTenantName(brand.name ?? "");
        setTenantLogoUrl(brand.logoUrl ?? null);
        localStorage.setItem("portal_tenant_id", String(brand.tenantId));
        if (brand.slug) localStorage.setItem("portal_business_slug", brand.slug);
        else localStorage.removeItem("portal_business_slug");
        setDefaultHeaders({ "x-tenant-id": String(brand.tenantId) });
        setBusinessState("ready");
      } catch {
        if (!controller.signal.aborted) setBusinessState("notfound");
      }
    })();
    return () => controller.abort();
  }, [businessSlug, search, form, queryClient]);

  const onSubmit = async (values: LoginForm) => {
    setIsPending(true);
    try {
      if (!tenantId || businessState !== "ready") {
        toast.error("This business link couldn't be verified.");
        return;
      }
      const loginUrl = portalApiUrl(`/api/portal/auth/login?tenant=${tenantId}`);
      const res = await fetch(loginUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-tenant-id": tenantId.toString(),
        },
        body: JSON.stringify({
          email: values.email.trim(),
          last4Phone: values.last4Phone,
          tenantId,
          ...(resolvedSlug ? { businessSlug: resolvedSlug } : {}),
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error((body as any).error ?? "We couldn't verify your details. Please try again.");
        return;
      }

      const data = await res.json();
      queryClient.clear();
      localStorage.setItem("portal_token", data.token);
      setDefaultHeaders({
        "x-portal-token": data.token,
      });
      toast.success(`Welcome back${data.customer?.name ? `, ${data.customer.name.split(" ")[0]}` : ""}!`);
      const next = new URLSearchParams(window.location.search).get("next");
      setLocation(safePortalNext(next) ?? "/home");
    } catch {
      toast.error("Connection error. Please try again.");
    } finally {
      setIsPending(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4 relative overflow-hidden">
      {/* Decorative blurs */}
      <div className="absolute top-[-20%] left-[-10%] w-[50%] h-[50%] rounded-full bg-primary/5 blur-[100px] pointer-events-none" />
      <div className="absolute bottom-[-20%] right-[-10%] w-[50%] h-[50%] rounded-full bg-secondary/20 blur-[100px] pointer-events-none" />

      <div className="w-full max-w-md z-10">
        {/* Brand header */}
        <div className="text-center mb-8">
          {tenantLogoUrl ? (
            <img
              src={tenantLogoUrl}
              alt={tenantName || "Company logo"}
              className="h-16 w-auto object-contain mx-auto mb-6"
            />
          ) : (
            <div className="w-16 h-16 bg-primary text-primary-foreground rounded-2xl flex items-center justify-center mx-auto mb-6 shadow-xl shadow-primary/20">
              <span className="text-3xl font-bold">
                {tenantName ? tenantName[0].toUpperCase() : "C"}
              </span>
            </div>
          )}
          <h1 className="text-3xl font-bold tracking-tight text-foreground">
            {tenantName ? `${tenantName} Portal` : "Client Portal"}
          </h1>
          <p className="text-muted-foreground mt-2">
            Manage your services, view invoices, and more.
          </p>
        </div>

        {businessState === "notfound" && (
          <div className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="text-business-notfound">
            We couldn't find this business. Check the link your service company sent you.
          </div>
        )}
        {businessState === "none" && (
          <p className="mb-4 rounded-lg border p-3 text-sm">Use the company-specific portal link provided by your service company. This page will not choose a different company for you.</p>
        )}
        {/* Login card */}
        {businessState !== "notfound" && (
        <Card className="border-border/50 shadow-2xl shadow-black/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Sign In
            </CardTitle>
            <CardDescription>
              Enter the email and last 4 digits of the phone number we have on file for your account.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                {/* Email */}
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Email Address</FormLabel>
                      <FormControl>
                        <div className="relative">
                          <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                          <Input
                            placeholder="you@example.com"
                            type="email"
                            autoComplete="email"
                            className="h-12 pl-10"
                            disabled={isPending}
                            {...field}
                          />
                        </div>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Last 4 of phone */}
                <FormField
                  control={form.control}
                  name="last4Phone"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Last 4 Digits of Phone Number</FormLabel>
                      <FormControl>
                        <div className="relative">
                          <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                          <Input
                            placeholder="1234"
                            type="tel"
                            inputMode="numeric"
                            autoComplete="tel"
                            maxLength={4}
                            className="h-12 pl-10 tracking-widest text-lg font-mono"
                            disabled={isPending}
                            {...field}
                            onChange={(e) =>
                              field.onChange(e.target.value.replace(/\D/g, "").slice(0, 4))
                            }
                          />
                        </div>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <Button
                  type="submit"
                  className="w-full h-12 text-md font-medium mt-2"
                  disabled={isPending || businessState !== "ready"}
                >
                  {isPending ? (
                    <>
                      <Loader2 className="mr-2 w-4 h-4 animate-spin" />
                      Signing in…
                    </>
                  ) : (
                    <>
                      Sign In
                      <ArrowRight className="ml-2 w-4 h-4" />
                    </>
                  )}
                </Button>
              </form>
            </Form>
          </CardContent>
        </Card>
        )}

        <div className="mt-8 text-center text-sm text-muted-foreground">
          <p>Secure self-service powered by Divine Edge OS</p>
        </div>
      </div>
    </div>
  );
}
