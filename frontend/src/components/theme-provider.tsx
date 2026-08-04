import { createContext, useContext, useEffect, useState } from "react";

type Theme = "dark" | "light" | "system";
type ResolvedTheme = "dark" | "light";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function systemTheme(): ResolvedTheme {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
};

type ThemeProviderState = {
  theme: Theme;
  // `theme` can be "system", which tells a consumer nothing about how the page
  // actually looks. Components that must pick a concrete variant rather than a
  // CSS class — the CodeMirror editor theme, for one — need this instead.
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
};

const initialState: ThemeProviderState = {
  theme: "system",
  resolvedTheme: "light",
  setTheme: () => null,
};

const ThemeProviderContext = createContext<ThemeProviderState>(initialState);

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = "vite-ui-theme",
  ...props
}: ThemeProviderProps) {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem(storageKey) as Theme) || defaultTheme,
  );
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    ((localStorage.getItem(storageKey) as Theme) || defaultTheme) === "system"
      ? systemTheme()
      : ((localStorage.getItem(storageKey) as Theme) || defaultTheme) as ResolvedTheme,
  );

  useEffect(() => {
    const root = window.document.documentElement;

    const apply = (next: ResolvedTheme) => {
      root.classList.remove("light", "dark");
      root.classList.add(next);
      setResolvedTheme(next);
    };

    if (theme !== "system") {
      apply(theme);
      return;
    }

    // Under "system" the OS can flip while the tab is open, so track the query
    // rather than reading it once.
    const mq = window.matchMedia(DARK_QUERY);
    const onChange = () => apply(mq.matches ? "dark" : "light");
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  const value = {
    theme,
    resolvedTheme,
    setTheme: (theme: Theme) => {
      localStorage.setItem(storageKey, theme);
      setTheme(theme);
    },
  };

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  );
}

export const useTheme = () => {
  const context = useContext(ThemeProviderContext);

  if (context === undefined)
    throw new Error("useTheme must be used within a ThemeProvider");

  return context;
};
