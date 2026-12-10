import type { InjectionKey, Ref } from "vue";

export type AppTheme = "system" | "light" | "dark";
export type ResolvedAppTheme = Exclude<AppTheme, "system">;
export const appThemeKey: InjectionKey<Readonly<Ref<ResolvedAppTheme>>> = Symbol("app-theme");

export function readAppTheme(value: unknown): AppTheme {
  return value === "light" || value === "dark" ? value : "system";
}

export function resolveAppTheme(preference: AppTheme, systemDark: boolean): ResolvedAppTheme {
  return preference === "system" ? (systemDark ? "dark" : "light") : preference;
}
