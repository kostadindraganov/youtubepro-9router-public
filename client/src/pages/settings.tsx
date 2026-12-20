import { FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ExternalLink, Eye, EyeOff, KeyRound, Loader2, Save, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface ApiKeyStatus {
  youtube: boolean;
  // 9Router is configured in the server environment only. The status API
  // returns a configured/not-configured boolean and model names, never a key.
  ninerouter: boolean;
  models: {
    text: string;
    image: string;
  };
}

interface KeyFieldProps {
  id: string;
  label: string;
  description: string;
  configured: boolean;
  inputRef: React.RefObject<HTMLInputElement>;
  providerUrl: string;
  providerLabel: string;
  children?: ReactNode;
}

const COMMUNITIES = [
  {
    id: "free",
    title: "AI Marketing Hub",
    tier: "Free community",
    url: "https://www.skool.com/ai-marketing-hub",
    colors: ["#F1B43C", "#3D8FD1", "#D64A43"],
  },
  {
    id: "pro",
    title: "AI Marketing Hub Pro",
    tier: "Pro community",
    url: "https://www.skool.com/ai-marketing-hub-pro",
    colors: ["#D64A43", "#E2A33A", "#4D9B65"],
  },
] as const;

function CommunityMark({
  colors,
}: {
  colors: readonly [string, string, string];
}) {
  const heights = ["h-3", "h-5", "h-4"] as const;

  return (
    <span
      aria-hidden="true"
      className="flex h-10 w-10 shrink-0 items-end justify-center gap-1 rounded-lg border border-border bg-background px-2 pb-2"
    >
      {colors.map((color, index) => (
        <span
          className={`w-1 rounded-full ${heights[index]}`}
          key={color}
          style={{ backgroundColor: color }}
        />
      ))}
    </span>
  );
}

function KeyField({
  id,
  label,
  description,
  configured,
  inputRef,
  providerUrl,
  providerLabel,
  children,
}: KeyFieldProps) {
  const [showKey, setShowKey] = useState(false);

  return (
    <div className="space-y-3 rounded-lg border border-border bg-background/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Label htmlFor={id} className="text-base">{label}</Label>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        <Badge
          variant="outline"
          className={configured
            ? "border-green-500/40 bg-green-500/10 text-green-500"
            : "text-muted-foreground"}
        >
          {configured ? "Configured" : "Not configured"}
        </Badge>
      </div>

      <div className="relative">
        <Input
          ref={inputRef}
          id={id}
          name={id}
          type={showKey ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          placeholder={configured ? "Enter a replacement key" : "Paste API key"}
          className="pr-11 font-mono"
          data-testid={`input-${id}`}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="absolute right-0 top-0"
          onClick={() => setShowKey((visible) => !visible)}
          aria-label={showKey ? `Hide ${label}` : `Show ${label}`}
        >
          {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </Button>
      </div>

      {children}

      <a
        href={providerUrl}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
      >
        {providerLabel}
        <ExternalLink className="h-3.5 w-3.5" />
      </a>
    </div>
  );
}

export default function SettingsPage() {
  const [status, setStatus] = useState<ApiKeyStatus>({
    youtube: false,
    ninerouter: false,
    models: { text: "", image: "" },
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const youtubeKeyRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  useEffect(() => {
    const loadStatus = async () => {
      try {
        const response = await fetch("/api/settings/status", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load settings.");
        setStatus(data as ApiKeyStatus);
      } catch (error: any) {
        setLoadError(error?.message || "Unable to load settings.");
      } finally {
        setIsLoading(false);
      }
    };

    loadStatus();
  }, []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const youtubeApiKey = youtubeKeyRef.current?.value.trim() || "";

    if (!youtubeApiKey) {
      toast({
        title: "No changes to save",
        description: "Enter a replacement YouTube API key. 9Router is configured in the server environment only.",
      });
      return;
    }

    setIsSaving(true);
    try {
      const response = await apiRequest("PUT", "/api/settings/api-keys", {
        youtubeApiKey,
      }) as { success: boolean; status: ApiKeyStatus };

      setStatus(response.status);
      if (youtubeKeyRef.current) youtubeKeyRef.current.value = "";
      toast({
        title: "API settings saved",
        description: "The local server is using the updated YouTube API key.",
      });
    } catch (error: any) {
      toast({
        title: "Could not save settings",
        description: error?.message || "Check the key and try again.",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6 md:p-8">
      <div>
        <div className="flex items-center gap-2 text-primary">
          <KeyRound className="h-5 w-5" />
          <span className="text-sm font-medium">Local connections</span>
        </div>
        <h1 className="mt-2 text-3xl font-bold">Settings</h1>
        <p className="mt-2 max-w-2xl text-muted-foreground">
          Connect the providers used for YouTube research and AI generation.
        </p>
      </div>

      <Alert>
        <ShieldCheck className="h-4 w-4" />
        <AlertTitle>Stored locally</AlertTitle>
        <AlertDescription>
          The YouTube key is written to the server's ignored <code>.env</code> file
          with owner-only permissions and is never returned to the browser.
          9Router (AI text and image) is configured only in the server
          environment; this page shows whether it is configured and which
          models are selected. Settings changes are accepted only from this machine.
        </AlertDescription>
      </Alert>

      {loadError && (
        <Alert variant="destructive">
          <AlertTitle>Settings unavailable</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>API connections</CardTitle>
          <CardDescription>
            Leave a configured field blank to keep its current value.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex min-h-48 items-center justify-center text-muted-foreground">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
              Loading connection status
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <KeyField
                id="youtube-api-key"
                label="YouTube Data API"
                description="Required for video search and research data."
                configured={status.youtube}
                inputRef={youtubeKeyRef}
                providerUrl="https://console.cloud.google.com/apis/credentials"
                providerLabel="Open Google Cloud credentials"
              />
              <div className="space-y-3 rounded-lg border border-border bg-background/50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-base font-medium">9Router AI</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Required for research insights, ideas, scripts, and thumbnail
                      generation. Configured in the server environment
                      (<code>NINEROUTER_BASE_URL</code>, <code>NINEROUTER_API_KEY</code>);
                      the key is never shown or editable here.
                    </p>
                  </div>
                  <Badge
                    variant="outline"
                    className={status.ninerouter
                      ? "border-green-500/40 bg-green-500/10 text-green-500"
                      : "text-muted-foreground"}
                  >
                    {status.ninerouter ? "Configured" : "Not configured"}
                  </Badge>
                </div>
                <div className="grid gap-4 border-t border-border pt-4 md:grid-cols-2">
                  <div className="space-y-1">
                    <p className="text-sm font-medium">Research and writing model</p>
                    <p className="font-mono text-sm text-muted-foreground" data-testid="text-ninerouter-text-model">
                      {status.models.text || "—"}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium">Thumbnail image model</p>
                    <p className="font-mono text-sm text-muted-foreground" data-testid="text-ninerouter-image-model">
                      {status.models.image || "—"}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <Button type="submit" disabled={isSaving || Boolean(loadError)} data-testid="button-save-api-settings">
                  {isSaving ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="mr-2 h-4 w-4" />
                  )}
                  Save and apply
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <Card aria-labelledby="community-heading">
        <CardHeader>
          <CardTitle id="community-heading" className="text-lg">
            Join the community
          </CardTitle>
          <CardDescription>
            Connect with AI marketers, share what you learn, and get support.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {COMMUNITIES.map((community) => (
            <a
              key={community.url}
              href={community.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Join ${community.title}, ${community.tier}`}
              className="group flex min-w-0 items-center gap-3 rounded-lg border border-border bg-background/50 p-3 transition-colors hover:border-primary/40 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`link-community-${community.id}`}
            >
              <CommunityMark colors={community.colors} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {community.title}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {community.tier}
                </span>
              </span>
              <ExternalLink
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
              />
            </a>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
